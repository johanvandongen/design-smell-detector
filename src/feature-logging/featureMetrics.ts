import type { LogEntry } from './featureLogEntry';
import { FeatureInterval, FeatureTimeline } from './featureTimeline';
import type { Table } from './table';

export interface NamedLog {
    name: string;
    entries: LogEntry[];
}

/**
 * Computes metrics from a log. Each metric is a method that returns a Table.
 * To add a metric, add a method and add it to `tables()`.
 */
export class FeatureMetrics {
    constructor(private readonly timeline: FeatureTimeline) {}

    static fromEntries(entries: readonly LogEntry[], endTime?: number): FeatureMetrics {
        return new FeatureMetrics(new FeatureTimeline(entries, endTime));
    }

    tables(): Table[] {
        return [this.summary(), this.timePerFeature()];
    }

    summary(): Table {
        return {
            name: 'summary',
            title: 'Summary',
            columns: [
                { header: 'Logged time', type: 'duration' },
                { header: 'Entries', type: 'count' },
            ],
            rows: [[this.timeline.loggedTime, this.timeline.entryCount]],
        };
    }

    /** Per feature, target and view: how long it was on, and how often the user or the tool turned it on. */
    timePerFeature(): Table {
        const groups = new Map<string, FeatureInterval[]>();
        for (const interval of this.timeline.intervals) {
            const key = `${interval.feature}|${interval.target}|${interval.view}`;
            groups.set(key, [...(groups.get(key) ?? []), interval]);
        }

        const sortedKeys = [...groups.keys()].sort((a, b) => a.localeCompare(b));
        const rows = sortedKeys.map((key) => {
            const intervals = groups.get(key)!;
            const startedByUser = intervals.filter((interval) => interval.startedBy === 'user');
            const timeOn = FeatureMetrics.totalDuration(intervals);
            const { feature, target, category, view } = intervals[0];
            return [
                feature,
                target,
                category,
                view,
                timeOn,
                this.timeline.loggedTime > 0 ? timeOn / this.timeline.loggedTime : null,
                FeatureMetrics.totalDuration(startedByUser),
                startedByUser.length,
                intervals.length - startedByUser.length,
            ];
        });

        return {
            name: 'time-per-feature',
            title: 'Time per feature',
            description: 'Turned on by tool counts resets, such as inspecting a cycle, and features that were already on when logging started.',
            columns: [
                { header: 'Feature', type: 'text' },
                { header: 'Target', type: 'text' },
                { header: 'Category', type: 'text' },
                { header: 'View', type: 'text' },
                { header: 'Time on', type: 'duration' },
                { header: '% of logged time', type: 'percent' },
                { header: 'Time on after a user click', type: 'duration' },
                { header: 'Turned on by user', type: 'count' },
                { header: 'Turned on by tool', type: 'count' },
            ],
            rows,
        };
    }

    /**
     * Computes every metric for each log, and joins the tables of the same metric into one with a 'Log' column.
     * Use it to compare logs.
     */
    static combine(logs: readonly NamedLog[]): Table[] {
        const combined = new Map<string, Table>();
        for (const log of logs) {
            for (const table of FeatureMetrics.fromEntries(log.entries).tables()) {
                if (!combined.has(table.name)) {
                    combined.set(table.name, { ...table, columns: [{ header: 'Log', type: 'text' }, ...table.columns], rows: [] });
                }
                combined.get(table.name)!.rows.push(...table.rows.map((row) => [log.name, ...row]));
            }
        }
        return [...combined.values()];
    }

    private static totalDuration(intervals: readonly FeatureInterval[]): number {
        return intervals.reduce((total, interval) => total + interval.end - interval.start, 0);
    }
}
