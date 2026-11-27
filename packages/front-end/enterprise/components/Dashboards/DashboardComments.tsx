import { Box, Flex } from "@radix-ui/themes";
import { createContext, ReactNode, useContext, useMemo, useState } from "react";
import { PiChatCircle, PiFlag, PiSparkle } from "react-icons/pi";
import { DashboardCommentThreadInterface } from "shared/enterprise";
import { date } from "shared/dates";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { TextField } from "@/ui/TextField";
import Button from "@/ui/Button";
import { Popover } from "@/ui/Popover";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import Markdown from "@/components/Markdown/Markdown";
import CommentCard from "@/components/Comments/CommentCard";
import CommentComposer from "@/components/Comments/CommentComposer";
import type { ChartAnnotation } from "@/enterprise/components/ProductAnalytics/chartAnnotations";

interface DashboardComments {
  threads: DashboardCommentThreadInterface[];
  add: (input: {
    threadId?: string;
    blockId?: string;
    annotationDate?: string;
    content: string;
  }) => Promise<void>;
  resolve: (threadId: string) => Promise<void>;
  // Off for people who can read the dashboard but not comment on it.
  canComment: boolean;
  onSendToAI?: (text: string) => void;
}

const DashboardCommentsContext = createContext<DashboardComments | null>(null);

// Blocks only show comments under this; experiment dashboards have none.
export function DashboardCommentsProvider({
  enabled = true,
  canComment,
  dashboardId,
  version,
  onSendToAI,
  children,
}: {
  // Off: blocks show no comment or annotation buttons.
  enabled?: boolean;
  canComment: boolean;
  dashboardId: string;
  // The version on screen: a comment is stamped with it, and later ones are hidden.
  version: number;
  onSendToAI?: (text: string) => void;
  children: ReactNode;
}) {
  const { apiCall } = useAuth();
  const { data, mutate } = useApi<{
    threads: DashboardCommentThreadInterface[];
  }>(`/dashboards/${dashboardId}/comments`, { shouldRun: () => enabled });
  // Stable between renders: charts redraw when their annotations change identity.
  const threads = useMemo(
    () => (data?.threads ?? []).filter((t) => t.version <= version),
    [data, version],
  );
  const call = async (path: string, method: string, body: unknown) => {
    await apiCall(`/dashboards/${dashboardId}/comments${path}`, {
      method,
      body: JSON.stringify(body),
    });
    await mutate();
  };
  if (!enabled) return <>{children}</>;
  return (
    <DashboardCommentsContext.Provider
      value={{
        threads,
        add: (input) => call("", "POST", { ...input, version }),
        resolve: (threadId) => call(`/${threadId}`, "PUT", { resolved: true }),
        canComment,
        onSendToAI,
      }}
    >
      {children}
    </DashboardCommentsContext.Provider>
  );
}

export function DashboardBlockComments({
  blockId,
  blockTitle,
}: {
  blockId: string;
  blockTitle: string;
}) {
  const comments = useContext(DashboardCommentsContext);
  const { users } = useUser();
  const [error, setError] = useState<string | null>(null);
  if (!comments) return null;

  const open = comments.threads.filter(
    (t) => t.blockId === blockId && !t.resolved && !t.annotationDate,
  );
  // ponytail: a new comment joins the block's open thread; add parallel threads if people ask.
  const thread = open[0];
  const count = open.reduce((n, t) => n + t.comments.length, 0);

  return (
    <Popover
      triggerAsChild
      side="bottom"
      align="end"
      // A long thread scrolls instead of pushing the form off screen.
      maxHeight={480}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          color={count ? "violet" : "gray"}
          icon={<PiChatCircle />}
          title="Comments"
          aria-label={`Comments on ${blockTitle}`}
        >
          {count || ""}
        </Button>
      }
      content={
        <Flex direction="column" gap="3" width="320px">
          {open.map((t) => (
            <Flex key={t.id} direction="column" gap="2">
              {t.comments.map((c, i) => {
                const user = users.get(c.userId);
                return (
                  <CommentCard
                    key={i}
                    compact
                    user={{
                      type: "dashboard",
                      id: c.userId,
                      email: user?.email ?? "",
                      name: user?.name ?? "",
                    }}
                    metadata={`commented on ${date(c.date)}`}
                    body={<Markdown>{c.content}</Markdown>}
                  />
                );
              })}
              <Flex gap="2">
                {comments.canComment ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    setError={setError}
                    onClick={() => comments.resolve(t.id)}
                  >
                    Resolve
                  </Button>
                ) : null}
                {comments.onSendToAI ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<PiSparkle />}
                    onClick={() =>
                      comments.onSendToAI?.(
                        `Comment on "${blockTitle}": ${t.comments
                          .map((c) => c.content)
                          .join("\n")}`,
                      )
                    }
                  >
                    Send to AI
                  </Button>
                ) : null}
              </Flex>
            </Flex>
          ))}
          {open.length === 0 && !comments.canComment ? (
            <Text size="sm" color="text-low">
              No comments on this block.
            </Text>
          ) : null}
          {error ? <HelperText status="error">{error}</HelperText> : null}
          {comments.canComment ? (
            <CommentComposer
              compact
              cta={thread ? "Reply" : "Comment"}
              placeholder={thread ? "Reply…" : "Comment on this block…"}
              onSubmit={(content) =>
                comments.add(
                  thread
                    ? { threadId: thread.id, content }
                    : { blockId, content },
                )
              }
            />
          ) : null}
        </Flex>
      }
    />
  );
}

// The dated notes to draw on a block's chart; empty outside a comments provider.
export function useBlockAnnotations(
  blockId?: string,
): (ChartAnnotation & { id: string })[] {
  const threads = useContext(DashboardCommentsContext)?.threads;
  return useMemo(
    () =>
      (threads ?? []).flatMap((t) =>
        t.blockId === blockId && t.annotationDate && !t.resolved
          ? [
              {
                id: t.id,
                date: t.annotationDate,
                text: t.comments[0]?.content ?? "",
              },
            ]
          : [],
      ),
    [threads, blockId],
  );
}

export function DashboardBlockAnnotations({
  blockId,
  blockTitle,
}: {
  blockId: string;
  blockTitle: string;
}) {
  const comments = useContext(DashboardCommentsContext);
  const annotations = useBlockAnnotations(blockId);
  const [day, setDay] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!comments) return null;
  // Nothing to read and nothing they may add.
  if (!comments.canComment && annotations.length === 0) return null;

  return (
    <Popover
      triggerAsChild
      side="bottom"
      align="end"
      // A long thread scrolls instead of pushing the form off screen.
      maxHeight={480}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          color={annotations.length ? "violet" : "gray"}
          icon={<PiFlag />}
          title="Annotations: dated notes drawn on the chart"
          aria-label={`Annotations on ${blockTitle}`}
        >
          {annotations.length || ""}
        </Button>
      }
      content={
        <Flex direction="column" gap="3" width="320px">
          {annotations.map((a) => (
            <Flex key={a.id} align="start" gap="2">
              <Flex direction="column" flexGrow="1">
                <Text size="sm" weight="medium">
                  {date(a.date, "UTC")}
                </Text>
                <Text size="sm">{a.text}</Text>
              </Flex>
              {comments.canComment ? (
                <Button
                  variant="ghost"
                  color="red"
                  size="sm"
                  setError={setError}
                  onClick={() => comments.resolve(a.id)}
                >
                  Remove
                </Button>
              ) : null}
            </Flex>
          ))}
          {error ? <HelperText status="error">{error}</HelperText> : null}
          {comments.canComment ? (
            <>
              <TextField
                size="sm"
                type="date"
                label="Date"
                helpText="Drawn on the chart when this day is inside its date range."
                value={day}
                onChange={(e) => setDay(e.target.value)}
              />
              <TextField
                size="sm"
                label="Note"
                placeholder="What happened on this day"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <Box>
                <Button
                  size="sm"
                  disabled={!day || !text.trim()}
                  setError={setError}
                  onClick={async () => {
                    await comments.add({
                      blockId,
                      annotationDate: day,
                      content: text,
                    });
                    setDay("");
                    setText("");
                  }}
                >
                  Add annotation
                </Button>
              </Box>
            </>
          ) : null}
        </Flex>
      }
    />
  );
}
