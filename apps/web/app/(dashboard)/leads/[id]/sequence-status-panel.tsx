"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { TLeadStatus } from "@client/shared/types";
import { isTerminalState } from "@client/shared";
import type { TSequenceView, TSequenceStepTone } from "@/lib/sequences/progress";
import { useDictionary } from "@/lib/i18n/provider";
import { trackForLeadStatus } from "@/lib/sequences/track-for-status";

// Accent colour for the current step's status line, by tone.
const TONE_CLASS: Record<TSequenceStepTone, string> = {
  approved: "text-emerald-600 dark:text-emerald-400 font-medium",
  awaiting: "text-amber-600 dark:text-amber-400 font-medium",
  preparing: "text-muted-foreground",
  hold: "text-orange-600 dark:text-orange-400 font-medium",
  error: "text-red-600 dark:text-red-400 font-medium",
  overdue: "text-red-600 dark:text-red-400 font-medium",
  paused: "text-sky-600 dark:text-sky-400 font-medium",
  sent: "text-muted-foreground",
  done: "text-muted-foreground",
  scheduled: "text-muted-foreground",
};

export function SequenceStatusPanel({
  leadId,
  status,
  sequence,
}: {
  leadId: string;
  status: TLeadStatus;
  sequence?: TSequenceView | null;
}) {
  const t = useDictionary();
  const router = useRouter();
  const canStart = !isTerminalState(status) && status !== "in_sequence";
  const [loading, setLoading] = useState(false);

  async function startSequence() {
    setLoading(true);
    try {
      const r = await fetch("/api/sequences/enroll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        // G-022: the track follows the lead status (call happened or no-show).
        body: JSON.stringify({ leadId, track: trackForLeadStatus(status) }),
      });
      if (!r.ok) {
        toast.error(t.leads.sequenceStatus.startError);
        return;
      }
      toast.success(t.leads.sequenceStatus.started);
      router.refresh();
    } catch {
      toast.error(t.leads.sequenceStatus.startError);
    } finally {
      setLoading(false);
    }
  }

  const finished = sequence?.status === "completed";
  const nextSendDisplay = sequence
    ? finished
      ? t.leads.sequenceStatus.complete
      : sequence.status === "paused"
        ? t.leads.sequenceStatus.paused
        : sequence.status === "cancelled"
          ? t.leads.sequenceStatus.stopped
          : sequence.status === "held"
            ? t.leads.sequenceStatus.onHold
            : (sequence.nextSendLabel ?? "-")
    : "-";

  return (
    <section data-tour="sequence-panel" className="rounded-2xl backdrop-blur-md bg-white/10 dark:bg-white/5 border border-white/10 p-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] space-y-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-xl font-semibold">{t.leads.sequenceStatus.heading}</h2>
        {sequence && (
          <span className="text-xs text-muted-foreground">
            {finished
              ? t.leads.sequenceStatus.stepsOf(sequence.totalSteps)
              : t.leads.sequenceStatus.stepOf(sequence.currentStep, sequence.totalSteps)}
          </span>
        )}
      </div>

      <div className="space-y-2 text-sm">
        <div className="flex justify-between">
          <span className="text-muted-foreground">{t.leads.sequenceStatus.statusLabel}</span>
          <span>{t.leads.status[status] ?? status}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted-foreground">{t.leads.sequenceStatus.nextSend}</span>
          <span className="font-mono text-muted-foreground">{nextSendDisplay}</span>
        </div>
      </div>

      {sequence && sequence.steps.length > 0 && (
        <div className="space-y-1 pt-1">
          <p className="text-xs font-medium text-muted-foreground">{sequence.trackLabel}</p>
          <ol className="pt-1">
            {sequence.steps.map((step, i) => {
              const isLast = i === sequence.steps.length - 1;
              const done = step.state === "done";
              const next = step.state === "next";
              return (
                <li key={step.index} className="flex gap-3">
                  <div className="flex flex-col items-center">
                    <span
                      className={[
                        "flex h-5 w-5 items-center justify-center rounded-full border text-[10px] font-medium transition-colors",
                        done
                          ? "border-primary bg-primary text-primary-foreground"
                          : next
                            ? "border-primary bg-background text-primary ring-2 ring-primary/25"
                            : "border-border bg-transparent text-muted-foreground",
                      ].join(" ")}
                      aria-hidden
                    >
                      {done ? <Check className="h-3 w-3" /> : step.index}
                    </span>
                    {!isLast && (
                      <span
                        className={[
                          "my-1 w-px flex-1",
                          done ? "bg-primary/50" : "bg-border",
                        ].join(" ")}
                      />
                    )}
                  </div>
                  <div className={isLast ? "pb-0.5" : "pb-4"}>
                    <p
                      className={[
                        "text-sm leading-5",
                        next ? "font-semibold text-foreground" : "font-medium",
                        !done && !next ? "text-muted-foreground" : "",
                      ].join(" ")}
                    >
                      {t.leads.sequenceStatus.stepLabel(step.index)}
                    </p>
                    <p className={["text-xs", TONE_CLASS[step.tone]].join(" ")}>{step.detail}</p>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {canStart && (
        <Button
          variant="outline"
          className="w-full"
          disabled={loading}
          onClick={startSequence}
          aria-label={t.leads.sequenceStatus.startAria}
        >
          {loading ? t.leads.sequenceStatus.starting : t.leads.sequenceStatus.start}
        </Button>
      )}
    </section>
  );
}
