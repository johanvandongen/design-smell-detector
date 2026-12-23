/**
 * Logs feature use for the user study.
 * The log is kept in localStorage, so it survives a reload. Download it from the settings dialog,
 * or read it in the console with `featureLog.entries()`.
 *
 * Two kinds of entries:
 * - state: a feature turned on or off (`active`). Compute how long it was on from consecutive entries
 *   with the same feature, target and view. `trigger` is 'user' for a click, 'auto' when the tool reset it.
 * - event: a one-off action, without duration.
 *
 * To log a new feature, call `logFeatureState` where its state changes, or `logFeatureEvent` for an action.
 */

const STORAGE_KEY = 'featureLog';

const loadEntries = () => {
	try {
		return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? [];
	} catch {
		return [];
	}
};

let entries = loadEntries();

/** Last logged state per feature, so a call that does not change the state is not logged. */
const lastStates = new Map();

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
	if (lastStates.get(key) === active) {
		return;
	}
	lastStates.set(key, active);
	append({ kind: 'state', feature, target, view, active, trigger, ...extra });
}

/** Logs an action without duration, for example selecting a cycle. */
export function logFeatureEvent(feature, details = {}) {
	append({ kind: 'event', feature, ...details });
}

/** Converts a view's element id ('#tab-baseline') to its name ('baseline'). */
export const viewName = (elementId) => elementId?.replace('#tab-', '') ?? null;

export const featureLog = {
	entries: () => entries,
	clear: () => {
		entries = [];
		lastStates.clear();
		localStorage.removeItem(STORAGE_KEY);
	},
	download: () => {
		const blob = new Blob([JSON.stringify(entries, null, 2)], { type: 'application/json' });
		const fileName = `feature-log-${new Date().toISOString().replaceAll(':', '-')}.json`;
		saveAs(blob, fileName); // FileSaver, loaded in index.html
	},
};

window.featureLog = featureLog;
