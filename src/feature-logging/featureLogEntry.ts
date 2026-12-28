/**
 * The entries of a feature log, as FeatureLogger writes them and a downloaded log contains them.
 *
 * - state: a feature turned on or off (`active`).
 * - event: a one-off action, without duration. A log starts with 'logging-start'.
 */

export type Trigger = 'user' | 'auto' | 'initial'; /** 'user' for a click, 'auto' when the tool changed it, 'initial' for a feature that was on when logging started. */

export interface StateDetails {
    target?: string | null; /** What the feature acts on, such as an edge label or a scope. */
    view?: string | null; /** 'baseline' or 'preview'. */
    trigger?: Trigger;
    category?: string | null; /** For edge visibility: 'direct', 'composed' or 'other'. */
}

export interface StateData {
    kind: 'state';
    feature: string;
    active: boolean;
    target: string | null;
    view: string | null;
    trigger: Trigger;
    category?: string | null;
}

export interface EventData {
    kind: 'event';
    feature: string;
    target?: string | null;
}

interface Timestamped {
    time: string; /** ISO time */
    timestamp: number; /** Milliseconds since 1970 */
}

export type StateEntry = StateData & Timestamped;
export type EventEntry = EventData & Timestamped;
export type LogEntry = StateEntry | EventEntry;
