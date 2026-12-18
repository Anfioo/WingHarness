// File preview dialogs for the AI config sync page.
//
// `AssetFilePreviewDialog` reads a repository file through git-core and shows
// it beside its committed diff. `CandidateFilePreviewDialog` reads a scan
// candidate through a loader the caller supplies (the candidate's content is
// served by the agent-sync commands). Both keep the same loading, error and
// binary/oversized handling.

import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { diffFile, readFile } from "@/commands";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DiffViewer } from "@/features/git/diff/diff-viewer";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { FileDiff } from "@/lib/git-core";

type LoadState<T> = {
  data: T | null;
  error: string | null;
  loading: boolean;
};

const IDLE_CONTENT: LoadState<string> = { data: null, error: null, loading: false };
const IDLE_DIFF: LoadState<FileDiff> = { data: null, error: null, loading: false };

/** Turns a rejected command payload into displayable text. */
function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return "";
}

/**
 * git-core's `read_file` reports a non-text or oversized file as a plain
 * English message. Match those before falling back to the generic failure.
 */
function contentErrorKey(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("utf-8") || lower.includes("binary")) {
    return "agent-sync.preview.binaryUnsupported";
  }
  if (lower.includes("5 mb") || lower.includes("too large") || lower.includes("larger than")) {
    return "agent-sync.preview.fileTooLarge";
  }
  return "agent-sync.preview.loadFailed";
}

function Loading() {
  const { t } = useAppTranslation();
  return (
    <div className="flex h-full items-center justify-center gap-2 p-6">
      <Loader2 className="text-muted-foreground size-4 animate-spin" />
      <span className="text-muted-foreground text-xs">{t("agent-sync.preview.loading")}</span>
    </div>
  );
}

function ErrorBody({
  message,
  detail,
  onRetry,
}: {
  message: string;
  detail: string;
  onRetry?: () => void;
}) {
  const { t } = useAppTranslation();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 py-6 text-center">
      <p className="text-foreground inline-flex items-center gap-1.5 text-sm">
        <AlertTriangle className="size-4 shrink-0 text-red-600 dark:text-red-400" />
        {message}
      </p>
      {detail !== "" && (
        <p className="text-muted-foreground max-w-full font-mono text-xs break-all select-all">
          {detail}
        </p>
      )}
      {onRetry !== undefined && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshCw />
          {t("agent-sync.common.retry")}
        </Button>
      )}
    </div>
  );
}

function ContentBody({ state, onRetry }: { state: LoadState<string>; onRetry?: () => void }) {
  const { t } = useAppTranslation();
  if (state.loading) return <Loading />;
  if (state.error !== null) {
    return (
      <ErrorBody message={t(contentErrorKey(state.error))} detail={state.error} onRetry={onRetry} />
    );
  }
  return <pre className="p-3 font-mono text-xs leading-5 whitespace-pre">{state.data}</pre>;
}

function DiffBody({ state, onRetry }: { state: LoadState<FileDiff>; onRetry?: () => void }) {
  const { t } = useAppTranslation();
  if (state.loading) return <Loading />;
  // An untracked file has no HEAD counterpart, so `diff_file` rejects it. That
  // is a normal empty state, not a failure worth an error banner.
  if (state.error !== null || state.data === null) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 py-6 text-center">
        <p className="text-muted-foreground text-sm">{t("agent-sync.preview.noCommittedDiff")}</p>
        {state.error !== null && state.error !== "" && (
          <p className="text-muted-foreground max-w-full font-mono text-xs break-all select-all">
            {state.error}
          </p>
        )}
        {state.error !== null && onRetry !== undefined && (
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw />
            {t("agent-sync.common.retry")}
          </Button>
        )}
      </div>
    );
  }
  return <DiffViewer diff={state.data} stacked />;
}

export type AssetFilePreviewDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Absolute path of the repository that holds the file. */
  storePath: string;
  /** Repository-relative path of the file to preview. */
  repoPath: string;
  /** Dialog heading; defaults to the generic preview title. */
  title?: string;
};

/** A repository file's content and its committed diff, side by side in tabs. */
export function AssetFilePreviewDialog({
  open,
  onOpenChange,
  storePath,
  repoPath,
  title,
}: AssetFilePreviewDialogProps) {
  const { t } = useAppTranslation();
  const [content, setContent] = useState<LoadState<string>>(IDLE_CONTENT);
  const [diff, setDiff] = useState<LoadState<FileDiff>>(IDLE_DIFF);
  const [contentTicket, setContentTicket] = useState(0);
  const [diffTicket, setDiffTicket] = useState(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setContent({ data: null, error: null, loading: true });
    readFile(storePath, repoPath)
      .then((text) => {
        if (!cancelled) setContent({ data: text, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (!cancelled) setContent({ data: null, error: errorMessage(error), loading: false });
      });
    return () => {
      cancelled = true;
    };
  }, [contentTicket, open, storePath, repoPath]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setDiff({ data: null, error: null, loading: true });
    diffFile(storePath, repoPath, false)
      .then((result) => {
        if (!cancelled) setDiff({ data: result, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (!cancelled) setDiff({ data: null, error: errorMessage(error), loading: false });
      });
    return () => {
      cancelled = true;
    };
  }, [diffTicket, open, storePath, repoPath]);

  const retryContent = () => setContentTicket((ticket) => ticket + 1);
  const retryDiff = () => setDiffTicket((ticket) => ticket + 1);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="short:gap-3 short:p-4 flex h-[85vh] w-[calc(100%-2rem)] flex-col overflow-hidden sm:max-w-4xl">
        <DialogHeader className="max-h-[25vh] shrink-0 overflow-y-auto pr-8">
          <DialogTitle className="leading-snug wrap-anywhere">
            {title ?? t("agent-sync.preview.title")}
          </DialogTitle>
          <DialogDescription className="font-mono text-xs wrap-anywhere" title={repoPath}>
            {repoPath}
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="content" className="flex min-h-0 flex-1 flex-col">
          <TabsList className="page-tabs max-w-full shrink-0 overflow-x-auto">
            <TabsTrigger value="content">{t("agent-sync.preview.tabContent")}</TabsTrigger>
            <TabsTrigger value="diff">{t("agent-sync.preview.tabDiff")}</TabsTrigger>
          </TabsList>
          <TabsContent value="content" className="flex min-h-0 flex-1 flex-col">
            <div className="bg-muted/30 min-h-0 flex-1 overflow-auto rounded-lg border">
              <ContentBody state={content} onRetry={retryContent} />
            </div>
          </TabsContent>
          <TabsContent value="diff" className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-auto rounded-lg border">
              <DiffBody state={diff} onRetry={retryDiff} />
            </div>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function DiffTextBody({ state, onRetry }: { state: LoadState<string>; onRetry?: () => void }) {
  const { t } = useAppTranslation();
  if (state.loading) return <Loading />;
  if (state.error !== null) {
    return (
      <ErrorBody message={t(contentErrorKey(state.error))} detail={state.error} onRetry={onRetry} />
    );
  }
  if (state.data === null || state.data.trim() === "") {
    return (
      <div className="flex h-full items-center justify-center px-6 py-6 text-center">
        <p className="text-muted-foreground text-sm">{t("agent-sync.preview.noDiff")}</p>
      </div>
    );
  }
  return (
    <pre className="p-3 font-mono text-xs leading-5 whitespace-pre">
      {state.data.split("\n").map((line, index) => {
        const tone =
          line.startsWith("+++") || line.startsWith("---")
            ? "text-muted-foreground"
            : line.startsWith("@@")
              ? "text-sky-700 dark:text-sky-400"
              : line.startsWith("+")
                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                : line.startsWith("-")
                  ? "bg-destructive/10 text-foreground"
                  : undefined;
        return (
          <div key={index} className={tone}>
            {line}
          </div>
        );
      })}
    </pre>
  );
}

export type CandidateFilePreviewDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Dialog heading; defaults to the generic preview title. */
  title?: string;
  /** Loads the candidate file's text; provided by the caller. */
  loadContent: () => Promise<string>;
  /** Loads the repository-vs-candidate unified diff; enables the Changes tab. */
  loadDiff?: () => Promise<string>;
};

/** A scan candidate's content and diff, loaded through the caller's wrappers. */
export function CandidateFilePreviewDialog({
  open,
  onOpenChange,
  title,
  loadContent,
  loadDiff,
}: CandidateFilePreviewDialogProps) {
  const { t } = useAppTranslation();
  const loadRef = useRef(loadContent);
  loadRef.current = loadContent;
  const loadDiffRef = useRef(loadDiff);
  loadDiffRef.current = loadDiff;
  const [content, setContent] = useState<LoadState<string>>(IDLE_CONTENT);
  const [diff, setDiff] = useState<LoadState<string>>(IDLE_CONTENT);
  const [contentTicket, setContentTicket] = useState(0);
  const [diffTicket, setDiffTicket] = useState(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setContent({ data: null, error: null, loading: true });
    loadRef
      .current()
      .then((text) => {
        if (!cancelled) setContent({ data: text, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (!cancelled) setContent({ data: null, error: errorMessage(error), loading: false });
      });
    return () => {
      cancelled = true;
    };
  }, [contentTicket, open]);

  useEffect(() => {
    if (!open) return;
    const loader = loadDiffRef.current;
    if (loader === undefined) return;
    let cancelled = false;
    setDiff({ data: null, error: null, loading: true });
    loader()
      .then((text) => {
        if (!cancelled) setDiff({ data: text, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (!cancelled) setDiff({ data: null, error: errorMessage(error), loading: false });
      });
    return () => {
      cancelled = true;
    };
  }, [diffTicket, open]);

  const retryContent = () => setContentTicket((ticket) => ticket + 1);
  const retryDiff = () => setDiffTicket((ticket) => ticket + 1);

  const body = (
    <div className="bg-muted/30 min-h-0 flex-1 overflow-auto rounded-lg border">
      <ContentBody state={content} onRetry={retryContent} />
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="short:gap-3 short:p-4 flex h-[85vh] w-[calc(100%-2rem)] flex-col overflow-hidden sm:max-w-4xl"
      >
        <DialogHeader className="max-h-[25vh] shrink-0 overflow-y-auto pr-8">
          <DialogTitle className="leading-snug wrap-anywhere">
            {title ?? t("agent-sync.preview.title")}
          </DialogTitle>
        </DialogHeader>
        {loadDiff === undefined ? (
          body
        ) : (
          <Tabs defaultValue="content" className="flex min-h-0 flex-1 flex-col">
            <TabsList className="page-tabs max-w-full shrink-0 overflow-x-auto">
              <TabsTrigger value="content">{t("agent-sync.preview.tabContent")}</TabsTrigger>
              <TabsTrigger value="diff">{t("agent-sync.preview.tabDiff")}</TabsTrigger>
            </TabsList>
            <TabsContent value="content" className="flex min-h-0 flex-1 flex-col">
              {body}
            </TabsContent>
            <TabsContent value="diff" className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 overflow-auto rounded-lg border">
                <DiffTextBody state={diff} onRetry={retryDiff} />
              </div>
            </TabsContent>
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  );
}
