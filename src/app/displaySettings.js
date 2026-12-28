/**
 * Settings that only change what is shown, used to run the user study.
 * Refactorings are still generated and ranked; a setting only hides them in the UI
 * by toggling a class on <body> (see style.css).
 * Settings are kept in localStorage, so they survive a reload (selecting a sample project reloads the page).
 */

import { featureLogger } from '../feature-logging/featureLogger.ts';
import { FeatureMetrics } from '../feature-logging/featureMetrics.ts';
import { FeatureLogReportView } from './featureLogReportView.ts';

const STORAGE_KEY = 'displaySettings';

const SETTINGS = [
	{ key: 'showRefactorings', checkboxId: '#setting-show-refactorings', hiddenClass: 'hide-refactorings' },
	{ key: 'showRefactoringScores', checkboxId: '#setting-show-scores', hiddenClass: 'hide-refactoring-scores' },
];

const DEFAULT_SETTINGS = { showRefactorings: true, showRefactoringScores: true };

const loadSettings = () => {
	try {
		const stored = JSON.parse(localStorage.getItem(STORAGE_KEY));
		return { ...DEFAULT_SETTINGS, ...stored };
	} catch {
		return { ...DEFAULT_SETTINGS };
	}
};

const saveSettings = (settings) => localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));

const applySettings = (settings) => {
	for (const setting of SETTINGS) {
		const isShown = settings[setting.key];
		document.body.classList.toggle(setting.hiddenClass, !isShown);
	}
};

export function bindDisplaySettings(ui) {
	const settings = loadSettings();
	applySettings(settings);

	for (const setting of SETTINGS) {
		const checkbox = ui.$(setting.checkboxId);
		checkbox.checked = settings[setting.key];
		ui.on('change', checkbox, () => {
			settings[setting.key] = checkbox.checked;
			saveSettings(settings);
			applySettings(settings);
		});
	}

	const dialog = ui.$('#settings-dialog');
	bindFeatureLogControls(ui);
	ui.on('click', ui.$('#settings-button'), () => {
		showFeatureLogControls(ui);
		dialog.showModal();
	});
	bindDialogClose(ui, dialog, '#settings-close');
}

const bindDialogClose = (ui, dialog, closeButtonId) => {
	ui.on('click', ui.$(closeButtonId), () => dialog.close());
	ui.on('click', dialog, (e) => { if (e.target === dialog) { dialog.close(); } });
};

/** The log controls are shown only while logging is enabled. */
const showFeatureLogControls = (ui) => {
	const enabled = featureLogger.isEnabled();
	ui.$('#setting-feature-logging').checked = enabled;
	ui.$('#feature-log-controls').hidden = !enabled;
	ui.$('#feature-log-count').textContent = `${featureLogger.getEntries().length} entries logged.`;
};

const confirmDeleteLog = (action) => confirm(`${action} deletes the feature log. Download it first if you need it. Continue?`);

const bindFeatureLogControls = (ui) => {
	const checkbox = ui.$('#setting-feature-logging');
	ui.on('change', checkbox, () => {
		const isDisabling = !checkbox.checked;
		if (isDisabling && !confirmDeleteLog('Turning off logging')) {
			checkbox.checked = true;
			return;
		}
		featureLogger.setEnabled(checkbox.checked);
		showFeatureLogControls(ui);
	});

	ui.on('click', ui.$('#feature-log-download'), () => featureLogger.download());
	ui.on('click', ui.$('#feature-log-clear'), () => {
		if (confirmDeleteLog('Clearing')) {
			featureLogger.clear();
			showFeatureLogControls(ui);
		}
	});

	const reportDialog = ui.$('#feature-log-report-dialog');
	ui.on('click', ui.$('#feature-log-report-button'), () => {
		const metrics = FeatureMetrics.fromEntries(featureLogger.getEntries(), Date.now()); // Logging is on, so the log runs until now
		FeatureLogReportView.render(ui.$('#feature-log-report'), metrics.tables());
		reportDialog.showModal();
	});
	bindDialogClose(ui, reportDialog, '#feature-log-report-close');
};
