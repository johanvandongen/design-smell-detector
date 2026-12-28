/**
 * Logs feature use for the user study. Logging is off until it is enabled in the settings dialog.
 * The log and the enabled setting are kept in localStorage, so they survive a reload. Download the log from
 * the settings dialog, or read it in the console with `featureLog.entries()`.
 *
 * Two kinds of entries:
 * - state: a feature turned on or off (`active`). Compute how long it was on from consecutive entries
 *   with the same feature, target and view (see featureLogReport.js). `trigger` is 'user' for a click,
 *   'auto' when the tool reset it, and 'initial' for a feature that was already on when logging started.
 * - event: a one-off action, without duration. The log starts with 'logging-start'.
 *   Disabling logging deletes the log, so a log covers one session.
 *
 * To log a new feature, call `logFeatureState` where its state changes, or `logFeatureEvent` for an action.
 */

const STORAGE_KEY = 'featureLog';
const ENABLED_KEY = 'featureLogEnabled';

const loadEntries = () => {
	try {
		return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? [];
	} catch {
		return [];
	}
};

let entries = loadEntries();
let enabled = localStorage.getItem(ENABLED_KEY) === 'true';

/**
 * Last state per feature, tracked also while logging is disabled. It skips calls that do not change the state,
 * and tells which features are already on when logging starts.
 */
const currentStates = new Map();

const append = (entry) => {
	const timestamp = Date.now();
	entries.push({ time: new Date(timestamp).toISOString(), timestamp, ...entry });
	localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
};

/**
 * @param feature for example 'edge-visibility'
 * @param active true if the feature is now on
 * @param details { target, view, trigger, ...extra }: target is what the feature acts on (an edge label, a scope),
 *   view is 'baseline' or 'preview', trigger is 'user' (default) or 'auto'. Extra fields are logged as they are.
 */
export function logFeatureState(feature, active, { target = null, view = null, trigger = 'user', ...extra } = {}) {
	const key = `${feature}|${target}|${view}`;
	if (currentStates.get(key)?.active === active) {
		return;
	}
	const entry = { kind: 'state', feature, target, view, active, trigger, ...extra };
	currentStates.set(key, entry);
	if (enabled) {
		append(entry);
	}
}

/** Logs an action without duration, for example selecting a cycle. */
export function logFeatureEvent(feature, details = {}) {
	if (enabled) {
		append({ kind: 'event', feature, ...details });
	}
}

/**
 * Logs an event after which the graph is built again (a page load, a new project). Every feature is logged
 * again as the new graph sets it.
 */
export function logGraphReset(feature, details = {}) {
	currentStates.clear();
	logFeatureEvent(feature, details);
}

/** Converts a view's element id ('#tab-baseline') to its name ('baseline'). */
export const viewName = (elementId) => elementId?.replace('#tab-', '') ?? null;

const startLogging = () => {
	append({ kind: 'event', feature: 'logging-start' });
	for (const state of currentStates.values()) {
		if (state.active) {
			append({ ...state, trigger: 'initial' });
		}
	}
};

export const featureLog = {
	entries: () => entries,
	isEnabled: () => enabled,
	/** Enabling starts a new log; disabling deletes the log. */
	setEnabled: (value) => {
		if (value === enabled) {
			return;
		}
		enabled = value;
		localStorage.setItem(ENABLED_KEY, String(enabled));
		featureLog.clear();
	},
	/** Deletes the log. If logging is on, a new log starts right away. */
	clear: () => {
		entries = [];
		localStorage.removeItem(STORAGE_KEY);
		if (enabled) {
			startLogging();
		}
	},
	download: () => {
		const blob = new Blob([JSON.stringify(entries, null, 2)], { type: 'application/json' });
		const fileName = `feature-log-${new Date().toISOString().replaceAll(':', '-')}.json`;
		saveAs(blob, fileName); // FileSaver, loaded in index.html
	},
};

window.featureLog = featureLog;
