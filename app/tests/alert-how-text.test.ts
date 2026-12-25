// When and how the alert comes, by what the installed app's alert does (core/bell-reply `alertHowText`). Riders sleep on these words.
import { expect, it } from 'vitest';
import { alertHowText } from '../src/core/bell-reply';
import type { AlertPlan } from '../src/core/journey';

it('says once, repeatedly, or a minute before', () => {
  const zh = (gps: boolean, steps: AlertPlan['steps'], short = false) => alertHowText('zh-Hant', gps, { steps, short });
  const en = (gps: boolean, steps: AlertPlan['steps'], short = false) => alertHowText('en', gps, { steps, short });
  expect(zh(false, 'once')).toBe('到站前一站通知一次，依手機的聲音設定響鈴或震動');
  expect(zh(false, 'repeated')).toBe('到站前一站連續提醒，依手機的聲音設定響鈴或震動');
  expect(zh(true, 'once')).toBe('到站前約 20 秒通知一次，依手機的聲音設定響鈴或震動');
  expect(zh(true, 'once', true)).toBe('到站前不到 20 秒通知一次，依手機的聲音設定響鈴或震動');
  expect(zh(true, 'repeated')).toBe('到站前約 20 秒起連續提醒，依手機的聲音設定響鈴或震動');
  expect(zh(true, 'ready-first')).toBe('到站前約 1～2 分鐘先通知，快到站時再連續提醒');
  // The early step is a GPS alert's only, and how near the GPS alert comes is no matter to one that counts stops.
  expect(zh(false, 'ready-first', true)).toBe(zh(false, 'repeated'));
  const sound = ' Sound and vibration follow your phone’s settings.';
  expect(en(false, 'repeated')).toBe(`We’ll alert you repeatedly, one stop before.${sound}`);
  expect(en(true, 'once')).toBe(`We’ll alert you once, about 20 seconds before the stop.${sound}`);
  expect(en(true, 'repeated', true)).toBe(`We’ll alert you repeatedly, starting less than 20 seconds before the stop.${sound}`);
});
