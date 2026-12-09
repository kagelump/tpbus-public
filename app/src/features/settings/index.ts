// features/settings: the ⋯ menu's dialogs (Experiments, Map colours, About and the update channel). Phase 2 step 2.1a moved them out of
// bootstrap.ts; 2.1b added the per-key settings effects (effects.ts), 2.1c the ⋯ menu and its switches (menu.ts) (docs/architecture/migration-plan.md).
export { SettingsController, type AboutInfo, type SettingsControllerDeps } from './controller';
export { SettingsView, type SettingsViewDeps } from './view';
export * from './model';
export { SettingsMenu, type SettingsMenuDeps } from './menu';
export { BOOT_EFFECTS, settingEffects, type SettingEffect } from './effects';
