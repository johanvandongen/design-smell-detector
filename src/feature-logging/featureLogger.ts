import type { EventData, LogEntry, StateData, StateDetails } from './featureLogEntry';

/** FileSaver, loaded in index.html. */
declare const saveAs: (blob: Blob, fileName: string) => void;

/**
 * Logs feature use for the user study. Logging is off until it is enabled in the settings dialog;
 * enabling starts a new log and disabling deletes it, so a log covers one session.
 * The log and the enabled setting are kept in localStorage, so they survive a reload.
 * In the console, read the log with `featureLogger.getEntries()`.
 *
 * To log a new feature, call `logState` where its state changes, or `logEvent` for an action.
 */
export class FeatureLogger {
    private static readonly STORAGE_KEY = 'featureLog';
    private static readonly ENABLED_KEY = 'featureLogEnabled';

    private entries: LogEntry[] = FeatureLogger.loadEntries();
    private enabled = localStorage.getItem(FeatureLogger.ENABLED_KEY) === 'true';

    /**
     * Last state per feature, tracked also while logging is disabled. It skips calls that do not change the state,
     * and tells which features are already on when logging starts.
     */
    private readonly currentStates = new Map<string, StateData>();

    /**
     * @param feature for example 'edge-visibility'
     * @param active true if the feature is now on
     */
    logState(feature: string, active: boolean, { target = null, view = null, trigger = 'user', category }: StateDetails = {}) {
        const key = `${feature}|${target}|${view}`;
        if (this.currentStates.get(key)?.active === active) {
            return;
        }
        const state: StateData = { kind: 'state', feature, target, view, active, trigger };
        if (category !== undefined) {
            state.category = category;
        }
        this.currentStates.set(key, state);
        if (this.enabled) {
            this.append(state);
        }
    }

    /** Logs an action without duration, for example selecting a cycle. */
    logEvent(feature: string, details: Omit<EventData, 'kind' | 'feature'> = {}) {
        if (this.enabled) {
            this.append({ kind: 'event', feature, ...details });
        }
    }

    /**
     * Logs an event after which the graph is built again (a page load, a new project). Every feature is logged
     * again as the new graph sets it.
     */
    logGraphReset(feature: string, details: Omit<EventData, 'kind' | 'feature'> = {}) {
        this.currentStates.clear();
        this.logEvent(feature, details);
    }

    getEntries(): readonly LogEntry[] {
        return this.entries;
    }

    isEnabled() {
        return this.enabled;
    }

    /** Enabling starts a new log; disabling deletes the log. */
    setEnabled(value: boolean) {
        if (value === this.enabled) {
            return;
        }
        this.enabled = value;
        localStorage.setItem(FeatureLogger.ENABLED_KEY, String(value));
        this.clear();
    }

    /** Deletes the log. If logging is on, a new log starts right away. */
    clear() {
        this.entries = [];
        localStorage.removeItem(FeatureLogger.STORAGE_KEY);
        if (this.enabled) {
            this.startLogging();
        }
    }

    /** Downloads the log as JSON. A 'log-download' event marks the end of the session in the downloaded log. */
    download() {
        this.logEvent('log-download');
        const blob = new Blob([JSON.stringify(this.entries, null, 2)], { type: 'application/json' });
        const fileName = `feature-log-${new Date().toISOString().replaceAll(':', '-')}.json`;
        saveAs(blob, fileName);
    }

    private startLogging() {
        this.append({ kind: 'event', feature: 'logging-start' });
        for (const state of this.currentStates.values()) {
            if (state.active) {
                this.append({ ...state, trigger: 'initial' });
            }
        }
    }

    private append(data: StateData | EventData) {
        const timestamp = Date.now();
        this.entries.push({ time: new Date(timestamp).toISOString(), timestamp, ...data });
        localStorage.setItem(FeatureLogger.STORAGE_KEY, JSON.stringify(this.entries));
    }

    private static loadEntries(): LogEntry[] {
        try {
            return JSON.parse(localStorage.getItem(FeatureLogger.STORAGE_KEY) ?? '[]');
        } catch {
            return [];
        }
    }
}

export const featureLogger = new FeatureLogger();

// For reading the log in the browser console
(window as unknown as { featureLogger: FeatureLogger }).featureLogger = featureLogger;
