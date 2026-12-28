/**
 * A quick report of a feature log (see featureLogger.js): how long each feature was on, and how often the
 * user or the tool turned it on. Meant for checking the log; script other statistics from the downloaded log.
 *
 * Time counts only while logging is on: from 'logging-start' to 'logging-stop'. A feature that is still on
 * is counted until logging stops, the page reloads, a new project loads, or the end of the log.
 */

/** After these events, features are logged again from scratch, so every open interval ends. */
const RESET_EVENTS = new Set(['logging-start', 'logging-stop', 'page-load', 'load-project']);

const stateKey = (entry) => `${entry.feature}|${entry.target}|${entry.view}`;

const newRow = (entry) => ({
	feature: entry.feature,
	target: entry.target,
	category: entry.category ?? null,
	view: entry.view,
	timeOn: 0,
	timeOnStartedByUser: 0,
	turnedOnByUser: 0,
	turnedOnByTool: 0,
});

/**
 * @param entries the log entries, in order
 * @param endTime when the report ends: now for a log that is still being written, otherwise the last entry
 * @returns { loggedTime, rows }, with times in milliseconds
 */
export function computeFeatureReport(entries, endTime = entries.at(-1)?.timestamp ?? 0) {
	const rows = new Map();
	const openIntervals = new Map(); // key -> { start, trigger }
	let loggedTime = 0;
	// A log written before logging could be turned off has no 'logging-start': it starts at its first entry
	let loggingStartedAt = entries[0]?.feature === 'logging-start' ? null : entries[0]?.timestamp ?? null;

	const closeInterval = (key, time) => {
		const interval = openIntervals.get(key);
		if (!interval) {
			return;
		}
		const row = rows.get(key);
		const duration = time - interval.start;
		row.timeOn += duration;
		if (interval.trigger === 'user') {
			row.timeOnStartedByUser += duration;
		}
		openIntervals.delete(key);
	};
	const closeAllIntervals = (time) => [...openIntervals.keys()].forEach((key) => closeInterval(key, time));

	for (const entry of entries) {
		if (entry.kind === 'event') {
			if (RESET_EVENTS.has(entry.feature)) {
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

		const key = stateKey(entry);
		if (!entry.active) {
			closeInterval(key, entry.timestamp);
			continue;
		}
		if (openIntervals.has(key)) {
			continue;
		}
		if (!rows.has(key)) {
			rows.set(key, newRow(entry));
		}
		openIntervals.set(key, { start: entry.timestamp, trigger: entry.trigger });
		const row = rows.get(key);
		if (entry.trigger === 'user') {
			row.turnedOnByUser++;
		} else {
			row.turnedOnByTool++;
		}
	}

	closeAllIntervals(endTime);
	if (loggingStartedAt !== null) {
		loggedTime += endTime - loggingStartedAt;
	}

	const byName = (a, b) => `${a.feature}|${a.target}|${a.view}`.localeCompare(`${b.feature}|${b.target}|${b.view}`);
	return { loggedTime, rows: [...rows.values()].sort(byName) };
}

export const formatDuration = (milliseconds) => {
	const totalSeconds = Math.round(milliseconds / 1000);
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = String(totalSeconds % 60).padStart(2, '0');
	return `${minutes}m ${seconds}s`;
};

/** Renders the report into the element `selector` with the ui adapter's `r` and `h`. */
export function renderFeatureReport(ui, selector, report, entryCount) {
	const { h, r } = ui;
	const percentOfLoggedTime = (time) => report.loggedTime > 0 ? `${Math.round(100 * time / report.loggedTime)}%` : '-';
	const targetText = (row) => {
		if (row.target === null) {
			return '-';
		}
		return row.category ? `${row.target} (${row.category})` : row.target;
	};

	const summary = h('p', {}, [`Logged time: ${formatDuration(report.loggedTime)}. Entries: ${entryCount}.`]);
	if (report.rows.length === 0) {
		r(selector, [summary, h('p', {}, ['No feature was turned on while logging.'])]);
		return;
	}

	const headers = ['Feature', 'Target', 'View', 'Time on', '% of logged time', 'Time on after a user click', 'Turned on by user', 'Turned on by tool'];
	const cells = (row) => [
		row.feature,
		targetText(row),
		row.view ?? '-',
		formatDuration(row.timeOn),
		percentOfLoggedTime(row.timeOn),
		formatDuration(row.timeOnStartedByUser),
		String(row.turnedOnByUser),
		String(row.turnedOnByTool),
	];

	r(selector, [
		summary,
		h('p', {}, ['Turned on by tool counts resets, such as inspecting a cycle, and features that were already on when logging started.']),
		h('table', { class: 'feature-log-report' }, [
			h('thead', {}, [h('tr', {}, headers.map((header) => h('th', {}, [header])))]),
			h('tbody', {}, report.rows.map((row) => h('tr', {}, cells(row).map((cell) => h('td', {}, [cell]))))),
		]),
	]);
}
