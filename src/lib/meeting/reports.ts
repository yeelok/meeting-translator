import type { TargetLanguage } from "@/lib/languages";
import { buildReportPrompt, stripFence } from "./prompts";
import type { MeetingStore } from "./store";

/** Writes a meeting's report with Claude and saves it next to the transcript. One run per meeting at a time. */
export class ReportWriter {
  private running = new Map<string, Promise<void>>();

  constructor(
    private readonly store: Pick<MeetingStore, "get" | "save" | "saveReport">,
    private readonly runClaude: (prompt: string) => Promise<string>,
    private readonly model: string,
  ) {}

  isRunning(id: string): boolean {
    return this.running.has(id);
  }

  write(id: string, language?: TargetLanguage): Promise<void> {
    const existing = this.running.get(id);
    if (existing) {
      return existing;
    }
    const run = async () => {
      const record = await this.store.get(id);
      if (!record) {
        throw new Error("meeting not found");
      }
      record.report = { status: "writing" };
      await this.store.save(record);
      let failure: Error | null = null;
      try {
        if (record.segments.length === 0) {
          throw new Error("The meeting has no transcript to summarise");
        }
        const markdown = stripFence(await this.runClaude(buildReportPrompt(record, language ?? record.target)));
        await this.store.saveReport(id, markdown);
        record.report = { status: "done", model: this.model, writtenAt: Date.now() };
      } catch (error) {
        failure = error as Error;
        record.report = { status: "error", error: failure.message };
      }
      // The meeting may have been deleted meanwhile: do not bring it back.
      if (await this.store.get(id)) {
        await this.store.save(record);
      }
      if (failure) {
        throw failure;
      }
    };
    const promise = run().finally(() => this.running.delete(id));
    this.running.set(id, promise);
    return promise;
  }
}
