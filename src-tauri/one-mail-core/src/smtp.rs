// Part of the one-mail module, adapted from OneMail
// (https://github.com/zhihui-hu/one-mail), AGPL-3.0-only.
// See `UPSTREAM.md` in this crate for the porting record.

//! Message assembly and sending over SMTP, plus the optional copy into the
//! account's Sent folder.
//!
//! The SMTP conversation is spoken here rather than through `lettre`'s
//! transport: `lettre` opens its own TCP socket and cannot be handed a
//! proxied stream, while every mail connection goes through `crate::proxy`.
//! `lettre` still builds and formats the message.
//!
//! A copy that cannot be appended is a warning, never a failed send: SMTP has
//! already accepted the message and telling the user it failed would be a lie.

use std::fmt;
use std::fs;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use lettre::message::{header::ContentType, Attachment, Mailbox, Message, MultiPart, SinglePart};
use sqlx::Row;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::error::{OneMailError, OneMailResult};
use crate::models::{MailAddress, OutboxStatus, Security, SendInput, SendResult};
use crate::proxy::{self, MailConnection};
use crate::state::OneMailState;
use crate::transport::MailAccount;

/// Budget for connecting, handshaking and finishing one SMTP conversation.
pub(crate) const SMTP_TIMEOUT: Duration = Duration::from_secs(30);

/// Port to use when the account left it blank: implicit TLS is 465, STARTTLS is
/// 587.
pub(crate) fn default_port(security: Security) -> u16 {
    match security {
        Security::SslTls => 465,
        Security::Starttls | Security::None => 587,
    }
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/// One reply line group: `code` of the first line and the text of every line.
#[derive(Debug)]
struct Reply {
    code: u16,
    lines: Vec<String>,
}

impl Reply {
    fn summary(&self) -> String {
        let text = self.lines.join(" ");
        let text = text.trim();
        if text.is_empty() {
            self.code.to_string()
        } else {
            format!("{} {text}", self.code)
        }
    }
}

/// One open SMTP conversation and the authentication mechanisms the server
/// advertised in its last EHLO.
struct SmtpSession {
    host: String,
    port: u16,
    reader: BufReader<MailConnection>,
    auth_mechanisms: Vec<String>,
}

impl SmtpSession {
    async fn connect(
        host: &str,
        port: u16,
        security: Security,
        hello_name: &str,
        proxy_enabled: bool,
    ) -> OneMailResult<Self> {
        let stream = proxy::connect("SMTP", host, port, proxy_enabled).await?;
        let stream = match security {
            Security::SslTls => tls_connect(host, port, stream).await?,
            Security::Starttls | Security::None => stream,
        };
        let mut session = Self {
            host: host.to_string(),
            port,
            reader: BufReader::new(stream),
            auth_mechanisms: Vec::new(),
        };
        let greeting = session.read_reply().await?;
        if greeting.code != 220 {
            return Err(session.reply_error("greeting", &greeting));
        }
        session.ehlo(hello_name).await?;
        if security == Security::Starttls {
            let reply = session.command("STARTTLS").await?;
            if reply.code != 220 {
                return Err(session.reply_error("STARTTLS", &reply));
            }
            let stream = session.reader.into_inner();
            let stream = tls_connect(host, port, stream).await?;
            session.reader = BufReader::new(stream);
            session.ehlo(hello_name).await?;
        }
        Ok(session)
    }

    async fn read_reply(&mut self) -> OneMailResult<Reply> {
        read_reply(&mut self.reader, &self.host, self.port).await
    }

    async fn write_raw(&mut self, bytes: &[u8]) -> OneMailResult<()> {
        self.reader
            .write_all(bytes)
            .await
            .map_err(|error| talk_error(&self.host, self.port, &error))?;
        self.reader
            .flush()
            .await
            .map_err(|error| talk_error(&self.host, self.port, &error))
    }

    async fn command(&mut self, line: &str) -> OneMailResult<Reply> {
        self.write_raw(format!("{line}\r\n").as_bytes()).await?;
        self.read_reply().await
    }

    async fn ehlo(&mut self, hello_name: &str) -> OneMailResult<()> {
        let reply = self.command(&format!("EHLO {hello_name}")).await?;
        if reply.code != 250 {
            return Err(self.reply_error("EHLO", &reply));
        }
        // The first line names the server; the rest are its extensions.
        let mut mechanisms = Vec::new();
        for line in reply.lines.iter().skip(1) {
            let upper = line.to_ascii_uppercase();
            let rest = upper
                .strip_prefix("AUTH ")
                .or_else(|| upper.strip_prefix("AUTH="));
            if let Some(rest) = rest {
                mechanisms.extend(rest.split_whitespace().map(str::to_string));
            }
        }
        self.auth_mechanisms = mechanisms;
        Ok(())
    }

    async fn authenticate(&mut self, username: &str, password: &str) -> OneMailResult<()> {
        if self
            .auth_mechanisms
            .iter()
            .any(|mechanism| mechanism == "PLAIN")
        {
            let token = BASE64.encode(format!("\0{username}\0{password}"));
            let mut reply = self.command(&format!("AUTH PLAIN {token}")).await?;
            // A server that ignores the initial response sends an empty
            // challenge; answer it with the same token.
            let mut challenges = 0;
            while reply.code == 334 && challenges < 10 {
                challenges += 1;
                reply = self.command(&token).await?;
            }
            if reply.code == 235 {
                return Ok(());
            }
            return Err(self.reply_error("AUTH", &reply));
        }
        if self
            .auth_mechanisms
            .iter()
            .any(|mechanism| mechanism == "LOGIN")
        {
            let mut reply = self.command("AUTH LOGIN").await?;
            if reply.code == 334 {
                reply = self.command(&BASE64.encode(username)).await?;
            }
            if reply.code == 334 {
                reply = self.command(&BASE64.encode(password)).await?;
            }
            if reply.code == 235 {
                return Ok(());
            }
            return Err(self.reply_error("AUTH", &reply));
        }
        Err(OneMailError::auth_failed(format!(
            "The SMTP server at {}:{} does not offer a supported authentication mechanism.",
            self.host, self.port
        )))
    }

    fn reply_error(&self, stage: &str, reply: &Reply) -> OneMailError {
        if matches!(reply.code, 530 | 534 | 535) {
            return OneMailError::auth_failed(format!(
                "The SMTP server at {}:{} rejected the credentials: {}",
                self.host,
                self.port,
                reply.summary()
            ));
        }
        OneMailError::protocol(format!(
            "The SMTP server at {}:{} refused the {stage} command: {}",
            self.host,
            self.port,
            reply.summary()
        ))
    }
}

async fn read_reply(
    reader: &mut BufReader<MailConnection>,
    host: &str,
    port: u16,
) -> OneMailResult<Reply> {
    let mut lines = Vec::new();
    let mut code = 0u16;
    loop {
        let mut raw = Vec::new();
        let read = reader
            .read_until(b'\n', &mut raw)
            .await
            .map_err(|error| talk_error(host, port, &error))?;
        if read == 0 {
            return Err(talk_error(host, port, "the server closed the connection"));
        }
        let text = String::from_utf8_lossy(&raw);
        let line = text.trim_end_matches(['\r', '\n']);
        if line.len() < 3
            || !line.as_bytes()[..3]
                .iter()
                .all(|byte| byte.is_ascii_digit())
        {
            return Err(OneMailError::protocol(format!(
                "The SMTP server at {host}:{port} sent an unexpected reply: {line}"
            )));
        }
        let this_code: u16 = line[..3].parse().unwrap_or(0);
        if lines.is_empty() {
            code = this_code;
        }
        let continuation = line.as_bytes().get(3) == Some(&b'-');
        lines.push(line.get(4..).unwrap_or("").trim().to_string());
        if !continuation {
            break;
        }
    }
    Ok(Reply { code, lines })
}

fn talk_error(host: &str, port: u16, error: impl fmt::Display) -> OneMailError {
    OneMailError::network(format!(
        "Could not talk to the SMTP server at {host}:{port}: {error}"
    ))
}

async fn tls_connect(
    host: &str,
    port: u16,
    stream: MailConnection,
) -> OneMailResult<MailConnection> {
    let connector = async_native_tls::TlsConnector::new();
    let stream = connector.connect(host, stream).await.map_err(|error| {
        OneMailError::tls(format!(
            "TLS handshake with the SMTP server at {host}:{port} failed: {error}"
        ))
    })?;
    Ok(Box::new(stream))
}

/// The name announced in EHLO: the sender's domain, or `localhost` when the
/// address has no usable domain.
fn hello_name(email: &str) -> String {
    match email.rsplit_once('@') {
        Some((_, domain)) if !domain.is_empty() && domain.is_ascii() && domain.contains('.') => {
            domain.to_string()
        }
        _ => "localhost".to_string(),
    }
}

/// Normalize line endings to CRLF, double a leading dot on every line and end
/// with the `<CRLF>.<CRLF>` data terminator.
fn dot_stuffed(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len() + raw.len() / 64 + 8);
    let mut rest = raw;
    while !rest.is_empty() {
        let (line, next) = match rest.iter().position(|byte| *byte == b'\n') {
            Some(index) => (&rest[..index], &rest[index + 1..]),
            None => (rest, &[][..]),
        };
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        if line.first() == Some(&b'.') {
            out.push(b'.');
        }
        out.extend_from_slice(line);
        out.extend_from_slice(b"\r\n");
        rest = next;
    }
    out.extend_from_slice(b".\r\n");
    out
}

/// Check that the server accepts a connection, the credentials and a NOOP —
/// without sending a message.
pub(crate) async fn test_connection(
    host: &str,
    port: u16,
    security: Security,
    email: &str,
    password: &str,
    proxy_enabled: bool,
) -> OneMailResult<()> {
    let mut session =
        SmtpSession::connect(host, port, security, &hello_name(email), proxy_enabled).await?;
    session.authenticate(email, password).await?;
    let reply = session.command("NOOP").await?;
    if reply.code != 250 {
        return Err(OneMailError::protocol(format!(
            "The SMTP server at {host}:{port} rejected NOOP: {}",
            reply.summary()
        )));
    }
    let _ = session.command("QUIT").await;
    Ok(())
}

/// Send one message over a fresh SMTP session.
async fn deliver(
    host: &str,
    port: u16,
    security: Security,
    email: &str,
    password: &str,
    proxy_enabled: bool,
    sender: &str,
    recipients: &[String],
    raw: &[u8],
) -> OneMailResult<()> {
    let mut session =
        SmtpSession::connect(host, port, security, &hello_name(email), proxy_enabled).await?;
    session.authenticate(email, password).await?;
    let reply = session.command(&format!("MAIL FROM:<{sender}>")).await?;
    if reply.code != 250 {
        return Err(session.reply_error("MAIL FROM", &reply));
    }
    for recipient in recipients {
        let reply = session.command(&format!("RCPT TO:<{recipient}>")).await?;
        if !matches!(reply.code, 250 | 251) {
            return Err(OneMailError::protocol(format!(
                "The SMTP server at {host}:{port} refused the recipient {recipient}: {}",
                reply.summary()
            )));
        }
    }
    let reply = session.command("DATA").await?;
    if reply.code != 354 {
        return Err(session.reply_error("DATA", &reply));
    }
    session.write_raw(&dot_stuffed(raw)).await?;
    let reply = session.read_reply().await?;
    if reply.code != 250 {
        return Err(session.reply_error("message", &reply));
    }
    let _ = session.command("QUIT").await;
    Ok(())
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/// Send one message and, when the account has a Sent folder, append a copy.
pub async fn send(
    state: &OneMailState,
    account_id: i64,
    input: &SendInput,
) -> OneMailResult<SendResult> {
    let account = crate::transport::load_account(state, account_id).await?;
    crate::transport::ensure_supported_auth(account.auth_type)?;
    if !account.smtp_enabled {
        return Err(OneMailError::not_configured(
            "Sending is disabled for this account.",
        ));
    }
    let Some(host) = account
        .smtp_host
        .as_deref()
        .map(str::trim)
        .filter(|host| !host.is_empty())
        .map(str::to_string)
    else {
        return Err(OneMailError::not_configured(
            "This account has no SMTP host configured.",
        ));
    };
    if account.password.is_empty() {
        return Err(OneMailError::not_configured(
            "This account has no password stored. Edit the account and save one.",
        ));
    }
    if input.to.is_empty() && input.cc.is_empty() && input.bcc.is_empty() {
        return Err(OneMailError::invalid_input(
            "to",
            "A message needs at least one recipient.",
        ));
    }
    if let Some(smtp_auth_type) = account.smtp_auth_type {
        crate::transport::ensure_supported_auth(smtp_auth_type)?;
    }

    let security = account.smtp_security.unwrap_or(Security::Starttls);
    let port = account.smtp_port.unwrap_or_else(|| default_port(security));
    let message_id = message_id_for(state, input).await?;
    let message = build_message(&account, input, &message_id)?;
    // Format before sending: the same bytes go to the server and later to the
    // Sent folder, so the stored copy is byte-identical to what was delivered.
    let raw = message.formatted();
    let sender = message
        .envelope()
        .from()
        .map(|address| address.to_string())
        .unwrap_or_else(|| account.email.clone());
    let recipients: Vec<String> = message
        .envelope()
        .to()
        .iter()
        .map(|address| address.to_string())
        .collect();

    let outcome = tokio::time::timeout(
        SMTP_TIMEOUT,
        deliver(
            &host,
            port,
            security,
            &account.email,
            &account.password,
            account.proxy_enabled,
            &sender,
            &recipients,
            &raw,
        ),
    )
    .await;
    match outcome {
        Ok(Ok(())) => {}
        Ok(Err(error)) => return Err(error),
        Err(_) => {
            return Err(OneMailError::network(format!(
                "Sending through the SMTP server at {host}:{port} timed out after {}s.",
                SMTP_TIMEOUT.as_secs()
            )))
        }
    }

    let sent_at = now_iso8601();
    let warning = match crate::transport::append_to_sent(state, account_id, &raw).await {
        Ok(()) => None,
        Err(error) => {
            log::warn!(
                "Could not append the sent message of account {account_id} to its Sent folder: {}",
                error.message
            );
            Some(format!(
                "The message was sent, but the copy in the Sent folder could not be saved: {}",
                error.message
            ))
        }
    };

    Ok(SendResult {
        outbox_id: input.outbox_id.unwrap_or(0),
        status: OutboxStatus::Sent,
        rfc822_message_id: message_id,
        sent_at: Some(sent_at),
        warning,
    })
}

fn now_iso8601() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// Reuse the Message-ID already stored for the draft, so a retry does not look
/// like a second message; otherwise mint one.
async fn message_id_for(state: &OneMailState, input: &SendInput) -> OneMailResult<String> {
    if let Some(outbox_id) = input.outbox_id {
        let pool = state.pool().await?;
        let stored =
            sqlx::query("SELECT rfc822_message_id FROM outbox_messages WHERE outbox_id = ?1")
                .bind(outbox_id)
                .fetch_optional(&pool)
                .await
                .map_err(|error| {
                    OneMailError::database(format!(
                        "Could not read the outgoing message record: {error}"
                    ))
                })?;
        if let Some(row) = stored {
            let value: Option<String> = row.try_get("rfc822_message_id").unwrap_or_default();
            if let Some(value) = value.map(|value| value.trim().to_string()) {
                if !value.is_empty() {
                    return Ok(value);
                }
            }
        }
    }
    Ok(format!("<{}@one-mail.local>", uuid::Uuid::new_v4()))
}

/// Assemble the message: `multipart/alternative` for the body, wrapped in a
/// `multipart/mixed` when there are attachments.
pub(crate) fn build_message(
    account: &MailAccount,
    input: &SendInput,
    message_id: &str,
) -> OneMailResult<Message> {
    let from_email = parse_address(&account.email)?;
    let from_name = account
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .or_else(|| {
            let label = account.account_label.trim();
            (!label.is_empty()).then(|| label.to_string())
        });
    let mut builder = Message::builder()
        .from(Mailbox::new(from_name, from_email))
        .message_id(Some(message_id.to_string()));

    for address in &input.to {
        builder = builder.to(mailbox_of(address)?);
    }
    for address in &input.cc {
        builder = builder.cc(mailbox_of(address)?);
    }
    for address in &input.bcc {
        builder = builder.bcc(mailbox_of(address)?);
    }
    if let Some(in_reply_to) = non_empty(input.in_reply_to.as_deref()) {
        builder = builder.in_reply_to(in_reply_to.to_string());
    }
    if let Some(references) = non_empty(input.references_header.as_deref()) {
        builder = builder.references(references.to_string());
    }
    builder = builder.subject(input.subject.clone());

    let body = if input.body_html.trim().is_empty() {
        MultiPart::mixed().singlepart(SinglePart::plain(input.body_text.clone()))
    } else {
        MultiPart::mixed().multipart(
            MultiPart::alternative()
                .singlepart(SinglePart::plain(input.body_text.clone()))
                .singlepart(SinglePart::html(input.body_html.clone())),
        )
    };

    let mut mixed = body;
    for attachment in &input.attachments {
        let path = attachment
            .file_path
            .as_deref()
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .ok_or_else(|| {
                OneMailError::invalid_input(
                    "attachments",
                    format!(
                        "The attachment {} has no file on disk.",
                        attachment.filename
                    ),
                )
            })?;
        // Only the file name reaches the error: the full path is the user's
        // business, not something to copy into a log or a toast.
        let bytes = fs::read(path).map_err(|_| {
            OneMailError::invalid_input(
                "attachments",
                format!("The attachment {} could not be read.", attachment.filename),
            )
        })?;
        let content_type = ContentType::parse(
            attachment
                .mime_type
                .as_deref()
                .unwrap_or("application/octet-stream"),
        )
        .map_err(|_| {
            OneMailError::invalid_input(
                "attachments",
                format!(
                    "The attachment {} has an unsupported MIME type.",
                    attachment.filename
                ),
            )
        })?;
        mixed = mixed
            .singlepart(Attachment::new(attachment.filename.clone()).body(bytes, content_type));
    }

    builder.multipart(mixed).map_err(|error| {
        OneMailError::invalid_input("message", format!("Could not build the message: {error}"))
    })
}

fn mailbox_of(address: &MailAddress) -> OneMailResult<Mailbox> {
    let name = address
        .name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_string);
    Ok(Mailbox::new(name, parse_address(&address.email)?))
}

fn parse_address(value: &str) -> OneMailResult<lettre::address::Address> {
    value.trim().parse().map_err(|_| {
        OneMailError::invalid_input("address", format!("{value} is not a valid e-mail address."))
    })
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

#[cfg(test)]
mod tests {
    use super::{
        build_message, default_port, deliver, dot_stuffed, hello_name, parse_address,
        test_connection,
    };
    use crate::error::OneMailErrorCode;
    use crate::models::{
        AuthKind, ComposeKind, DraftAttachmentInput, MailAddress, Security, SendInput,
    };
    use crate::transport::MailAccount;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::{TcpListener, TcpStream};

    fn account() -> MailAccount {
        MailAccount {
            account_id: 1,
            provider_key: "custom".to_string(),
            email: "owner@example.com".to_string(),
            display_name: Some("Owner".to_string()),
            account_label: "Owner".to_string(),
            auth_type: AuthKind::Password,
            imap_host: "imap.example.com".to_string(),
            imap_port: 993,
            imap_security: Security::SslTls,
            smtp_host: Some("smtp.example.com".to_string()),
            smtp_port: Some(587),
            smtp_security: Some(Security::Starttls),
            smtp_auth_type: Some(AuthKind::Password),
            smtp_enabled: true,
            password: zeroize::Zeroizing::new("secret".to_string()),
            sync_enabled: true,
            proxy_enabled: true,
        }
    }

    fn input() -> SendInput {
        SendInput {
            outbox_id: Some(7),
            account_id: 1,
            compose_kind: ComposeKind::Reply,
            related_message_id: Some(3),
            to: vec![MailAddress {
                name: Some("Receiver".to_string()),
                email: "receiver@example.com".to_string(),
            }],
            cc: vec![MailAddress {
                name: None,
                email: "cc@example.com".to_string(),
            }],
            bcc: vec![MailAddress {
                name: None,
                email: "bcc@example.com".to_string(),
            }],
            subject: "Re: Report".to_string(),
            body_text: "Plain body".to_string(),
            body_html: "<p>Plain body</p>".to_string(),
            attachments: Vec::new(),
            in_reply_to: Some("<parent@example.com>".to_string()),
            references_header: Some("<parent@example.com> <other@example.com>".to_string()),
        }
    }

    fn formatted(message: &lettre::Message) -> String {
        String::from_utf8_lossy(&message.formatted()).into_owned()
    }

    async fn server_read_line(reader: &mut BufReader<TcpStream>) -> String {
        let mut line = String::new();
        reader.read_line(&mut line).await.expect("read line");
        line.trim_end_matches(['\r', '\n']).to_string()
    }

    async fn server_write(reader: &mut BufReader<TcpStream>, text: &str) {
        reader
            .get_mut()
            .write_all(text.as_bytes())
            .await
            .expect("write");
    }

    #[test]
    fn builds_a_multipart_alternative_message_with_threading_headers() {
        let message =
            build_message(&account(), &input(), "<abc@one-mail.local>").expect("build message");
        let raw = formatted(&message);

        assert!(raw.contains("Message-ID: <abc@one-mail.local>"));
        assert!(raw.contains("In-Reply-To: <parent@example.com>"));
        assert!(raw.contains("References: <parent@example.com> <other@example.com>"));
        assert!(raw.contains("Subject: Re: Report"));
        assert!(raw.contains("multipart/alternative"));
        assert!(raw.contains("receiver@example.com"));
        assert!(raw.contains("cc@example.com"));
        // `lettre` drops the Bcc header on purpose: those recipients travel in
        // the SMTP envelope only, so no delivered copy reveals them.
        assert!(!raw.contains("bcc@example.com"));
        assert_eq!(message.envelope().to().len(), 3);
    }

    #[test]
    fn a_plain_only_body_skips_the_html_part() {
        let mut input = input();
        input.body_html = "  ".to_string();
        let message =
            build_message(&account(), &input, "<abc@one-mail.local>").expect("build message");
        let raw = formatted(&message);

        assert!(!raw.contains("multipart/alternative"));
        assert!(raw.contains("Plain body"));
    }

    #[test]
    fn a_missing_attachment_reports_its_name_only() {
        let mut input = input();
        input.attachments = vec![DraftAttachmentInput {
            file_path: Some("C:/very/private/folder/report.pdf".to_string()),
            filename: "report.pdf".to_string(),
            mime_type: Some("application/pdf".to_string()),
            size_bytes: 10,
        }];
        let error = build_message(&account(), &input, "<abc@one-mail.local>")
            .expect_err("missing file must fail");

        assert!(error.message.contains("report.pdf"));
        assert!(!error.message.contains("very/private"));
    }

    #[test]
    fn an_attachment_without_a_path_is_rejected() {
        let mut input = input();
        input.attachments = vec![DraftAttachmentInput {
            file_path: None,
            filename: "report.pdf".to_string(),
            mime_type: None,
            size_bytes: 0,
        }];
        let error = build_message(&account(), &input, "<abc@one-mail.local>")
            .expect_err("missing path must fail");

        assert!(error.message.contains("report.pdf"));
    }

    #[test]
    fn rejects_an_address_that_is_not_an_address() {
        let error = parse_address("not-an-address").expect_err("must be rejected");
        assert!(error.message.contains("not-an-address"));
        assert!(parse_address(" owner@example.com ").is_ok());
    }

    #[test]
    fn default_ports_follow_the_security_mode() {
        assert_eq!(default_port(Security::SslTls), 465);
        assert_eq!(default_port(Security::Starttls), 587);
        assert_eq!(default_port(Security::None), 587);
    }

    #[test]
    fn hello_name_uses_the_sender_domain() {
        assert_eq!(hello_name("owner@example.com"), "example.com");
        assert_eq!(hello_name("owner@localhost"), "localhost");
        assert_eq!(hello_name("broken"), "localhost");
    }

    #[test]
    fn dot_stuffing_normalizes_newlines_and_terminates() {
        let stuffed = dot_stuffed(b"Subject: hi\r\n\r\n.leading\nsecond\r\n..double");
        assert_eq!(
            stuffed,
            b"Subject: hi\r\n\r\n..leading\r\nsecond\r\n...double\r\n.\r\n".to_vec()
        );
    }

    #[tokio::test]
    async fn test_connection_authenticates_with_plain_and_sends_noop() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.expect("accept");
            let mut reader = BufReader::new(socket);
            server_write(&mut reader, "220 fake.test ESMTP\r\n").await;
            let ehlo = server_read_line(&mut reader).await;
            assert_eq!(ehlo, "EHLO example.com");
            server_write(&mut reader, "250-fake.test\r\n250 AUTH PLAIN LOGIN\r\n").await;
            let auth = server_read_line(&mut reader).await;
            // base64("\0owner@example.com\0secret")
            assert_eq!(auth, "AUTH PLAIN AG93bmVyQGV4YW1wbGUuY29tAHNlY3JldA==");
            server_write(&mut reader, "235 2.7.0 accepted\r\n").await;
            assert_eq!(server_read_line(&mut reader).await, "NOOP");
            server_write(&mut reader, "250 ok\r\n").await;
            assert_eq!(server_read_line(&mut reader).await, "QUIT");
            server_write(&mut reader, "221 bye\r\n").await;
        });

        test_connection(
            "127.0.0.1",
            port,
            Security::None,
            "owner@example.com",
            "secret",
            true,
        )
        .await
        .expect("test connection");
        server.await.expect("server");
    }

    #[tokio::test]
    async fn a_rejected_password_is_an_auth_failure() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.expect("accept");
            let mut reader = BufReader::new(socket);
            server_write(&mut reader, "220 fake.test ESMTP\r\n").await;
            server_read_line(&mut reader).await;
            server_write(&mut reader, "250-fake.test\r\n250 AUTH PLAIN\r\n").await;
            server_read_line(&mut reader).await;
            server_write(&mut reader, "535 5.7.8 bad credentials\r\n").await;
        });

        let error = test_connection(
            "127.0.0.1",
            port,
            Security::None,
            "owner@example.com",
            "wrong",
            true,
        )
        .await
        .expect_err("must fail");
        assert_eq!(error.code, OneMailErrorCode::AuthFailed);
        assert!(error.message.contains("rejected the credentials"));
        server.await.expect("server");
    }

    #[tokio::test]
    async fn deliver_uses_login_auth_and_dot_stuffs_the_message() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.expect("accept");
            let mut reader = BufReader::new(socket);
            server_write(&mut reader, "220 fake.test ESMTP\r\n").await;
            assert_eq!(server_read_line(&mut reader).await, "EHLO example.com");
            server_write(&mut reader, "250-fake.test\r\n250 AUTH LOGIN\r\n").await;
            assert_eq!(server_read_line(&mut reader).await, "AUTH LOGIN");
            server_write(&mut reader, "334 VXNlcm5hbWU6\r\n").await;
            assert_eq!(
                server_read_line(&mut reader).await,
                "b3duZXJAZXhhbXBsZS5jb20="
            );
            server_write(&mut reader, "334 UGFzc3dvcmQ6\r\n").await;
            assert_eq!(server_read_line(&mut reader).await, "c2VjcmV0");
            server_write(&mut reader, "235 ok\r\n").await;
            assert_eq!(
                server_read_line(&mut reader).await,
                "MAIL FROM:<owner@example.com>"
            );
            server_write(&mut reader, "250 ok\r\n").await;
            assert_eq!(
                server_read_line(&mut reader).await,
                "RCPT TO:<receiver@example.com>"
            );
            server_write(&mut reader, "250 ok\r\n").await;
            assert_eq!(server_read_line(&mut reader).await, "DATA");
            server_write(&mut reader, "354 go\r\n").await;
            let mut body = Vec::new();
            loop {
                let line = server_read_line(&mut reader).await;
                if line == "." {
                    break;
                }
                body.push(line);
            }
            assert_eq!(
                body,
                vec!["Subject: hi", "", "..leading", "second", "..double"]
            );
            server_write(&mut reader, "250 queued\r\n").await;
            assert_eq!(server_read_line(&mut reader).await, "QUIT");
            server_write(&mut reader, "221 bye\r\n").await;
        });

        deliver(
            "127.0.0.1",
            port,
            Security::None,
            "owner@example.com",
            "secret",
            true,
            "owner@example.com",
            &["receiver@example.com".to_string()],
            b"Subject: hi\r\n\r\n.leading\nsecond\r\n.double",
        )
        .await
        .expect("deliver");
        server.await.expect("server");
    }
}
