// File preview dialogs for the AI config sync page.
//
// `AssetFilePreviewDialog` reads a repository file through git-core and shows
// it beside its committed diff. `CandidateFilePreviewDialog` reads a scan
// candidate through a loader the caller supplies (the candidate's content is
// served by the agent-sync commands). Both keep the same loading, error and
// binary/oversized handling.

import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { diffFile, readFile } from "@/commands";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
    <div className="flex min-h-48 items-center justify-center gap-2">
      <Loader2 className="text-muted-foreground size-4 animate-spin" />
      <span className="text-muted-foreground text-xs">{t("agent-sync.preview.loading")}</span>
    </div>
  );
}

function ContentBody({ state }: { state: LoadState<string> }) {
  const { t } = useAppTranslation();
  if (state.loading) return <Loading />;
  if (state.error !== null) {
    return (
      <div className="flex min-h-48 flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-destructive text-sm">{t(contentErrorKey(state.error))}</p>
        {state.error !== "" && (
          <p className="text-muted-foreground max-w-full font-mono text-xs break-all">
            {state.error}
          </p>
        )}
      </div>
    );
  }
  return <pre className="p-3 font-mono text-xs leading-5 whitespace-pre">{state.data}</pre>;
}

function DiffBody({ state }: { state: LoadState<FileDiff> }) {
  const { t } = useAppTranslation();
  if (state.loading) return <Loading />;
  // An untracked file has no HEAD counterpart, so `diff_file` rejects it. That
  // is a normal empty state, not a failure worth an error banner.
  if (state.error !== null || state.data === null) {
    return (
      <div className="flex min-h-48 flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-muted-foreground text-sm">{t("agent-sync.preview.noCommittedDiff")}</p>
        {state.error !== null && (
          <p className="text-faint max-w-full font-mono text-xs break-all">{state.error}</p>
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
  }, [open, storePath, repoPath]);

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
  }, [open, storePath, repoPath]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{title ?? t("agent-sync.preview.title")}</DialogTitle>
          <DialogDescription className="truncate font-mono text-xs">{repoPath}</DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="content" className="min-h-0 flex-1">
          <TabsList>
            <TabsTrigger value="content">{t("agent-sync.preview.tabContent")}</TabsTrigger>
            <TabsTrigger value="diff">{t("agent-sync.preview.tabDiff")}</TabsTrigger>
          </TabsList>
          <TabsContent value="content" className="min-h-0 flex-1">
            <div className="bg-muted/30 max-h-[58vh] min-h-48 overflow-auto rounded-lg border">
              <ContentBody state={content} />
            </div>
          </TabsContent>
          <TabsContent value="diff" className="min-h-0 flex-1">
            <div className="max-h-[58vh] min-h-48 overflow-auto rounded-lg border">
              <DiffBody state={diff} />
            </div>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function DiffTextBody({ state }: { state: LoadState<string> }) {
  const { t } = useAppTranslation();
  if (state.loading) return <Loading />;
  if (state.error !== null) {
    return (
      <div className="flex min-h-48 flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-destructive text-sm">{t(contentErrorKey(state.error))}</p>
        {state.error !== "" && (
          <p className="text-muted-foreground max-w-full font-mono text-xs break-all">
            {state.error}
          </p>
        )}
      </div>
    );
  }
  if (state.data === null || state.data.trim() === "") {
    return (
      <div className="flex min-h-48 items-center justify-center px-6 text-center">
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
                  ? "bg-destructive/10 text-destructive"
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
  }, [open]);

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
  }, [open]);

  const body = (
    <div className="bg-muted/30 max-h-[64vh] min-h-48 overflow-auto rounded-lg border">
      <ContentBody state={content} />
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{title ?? t("agent-sync.preview.title")}</DialogTitle>
        </DialogHeader>
        {loadDiff === undefined ? (
          body
        ) : (
          <Tabs defaultValue="content" className="min-h-0 flex-1">
            <TabsList>
              <TabsTrigger value="content">{t("agent-sync.preview.tabContent")}</TabsTrigger>
              <TabsTrigger value="diff">{t("agent-sync.preview.tabDiff")}</TabsTrigger>
            </TabsList>
            <TabsContent value="content" className="min-h-0 flex-1">
              {body}
            </TabsContent>
            <TabsContent value="diff" className="min-h-0 flex-1">
              <div className="max-h-[58vh] min-h-48 overflow-auto rounded-lg border">
                <DiffTextBody state={diff} />
              </div>
            </TabsContent>
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  );
}
