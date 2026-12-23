/**
 * Settings that only change what is shown, used to run the user study.
 * Refactorings are still generated and ranked; a setting only hides them in the UI
 * by toggling a class on <body> (see style.css).
 * Settings are kept in localStorage, so they survive a reload (selecting a sample project reloads the page).
 */

import { featureLog } from './featureLogger.js';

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

	const showLogCount = () => {
		ui.$('#feature-log-count').textContent = `${featureLog.entries().length} entries logged.`;
	};
	ui.on('click', ui.$('#feature-log-download'), () => featureLog.download());
	ui.on('click', ui.$('#feature-log-clear'), () => {
		if (confirm('Delete the feature log? Download it first if you need it.')) {
			featureLog.clear();
			showLogCount();
		}
	});

	const dialog = ui.$('#settings-dialog');
	ui.on('click', ui.$('#settings-button'), () => {
		showLogCount();
		dialog.showModal();
	});
	ui.on('click', ui.$('#settings-close'), () => dialog.close());
	ui.on('click', dialog, (e) => { if (e.target === dialog) { dialog.close(); } });
}
