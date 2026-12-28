import type { LogEntry, StateEntry, Trigger } from './featureLogEntry';

/** A period in which a feature was on. */
export interface FeatureInterval {
    feature: string;
    target: string | null;
    category: string | null;
    view: string | null;
    start: number;
    end: number;
    startedBy: Trigger;
}

/** Turns a log into the intervals in which each feature was on. Metrics are computed from these intervals. */
export class FeatureTimeline {
    /** After these events, features are logged again from scratch, so every open interval ends. */
    private static readonly RESET_EVENTS = new Set(['logging-start', 'logging-stop', 'page-load', 'load-project']);

    readonly intervals: FeatureInterval[] = [];
    readonly loggedTime: number; // Milliseconds
    readonly entryCount: number;

    /**
     * @param entries the log entries, in order
     * @param endTime when the log ends: now for a log that is still being written, otherwise its last entry
     */
    constructor(entries: readonly LogEntry[], endTime: number = entries.at(-1)?.timestamp ?? 0) {
        this.entryCount = entries.length;
        this.loggedTime = this.readEntries(entries, endTime);
    }

    /** Fills `intervals` and returns the logged time. */
    private readEntries(entries: readonly LogEntry[], endTime: number): number {
        const openIntervals = new Map<string, StateEntry>(); // key -> the entry that turned the feature on
        let loggedTime = 0;
        // A log of an older version has no 'logging-start': it starts at its first entry.
        let loggingStartedAt = entries[0]?.feature === 'logging-start' ? null : entries[0]?.timestamp ?? null;

        const closeInterval = (key: string, end: number) => {
            const start = openIntervals.get(key);
            if (!start) {
                return;
            }
            this.intervals.push({
                feature: start.feature,
                target: start.target,
                category: start.category ?? null,
                view: start.view,
                start: start.timestamp,
                end,
                startedBy: start.trigger,
            });
            openIntervals.delete(key);
        };
        const closeAllIntervals = (end: number) => [...openIntervals.keys()].forEach((key) => closeInterval(key, end));

        for (const entry of entries) {
            if (entry.kind === 'event') {
                if (FeatureTimeline.RESET_EVENTS.has(entry.feature)) {
                    closeAllIntervals(entry.timestamp);
                }
                if (entry.feature === 'logging-start' && loggingStartedAt === null) {
                    loggingStartedAt = entry.timestamp;
                }
                if (entry.feature === 'logging-stop' && loggingStartedAt !== null) {
                    loggedTime += entry.timestamp - loggingStartedAt;
                    loggingStartedAt = null;
                }
                continue;
            }

            const key = `${entry.feature}|${entry.target}|${entry.view}`;
            if (!entry.active) {
                closeInterval(key, entry.timestamp);
            } else if (!openIntervals.has(key)) {
                openIntervals.set(key, entry);
            }
        }

        closeAllIntervals(endTime);
        if (loggingStartedAt !== null) {
            loggedTime += endTime - loggingStartedAt;
        }
        return loggedTime;
    }
}
