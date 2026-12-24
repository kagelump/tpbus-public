// When and how the alert comes, by what the installed app's alert does (core/bell-reply `alertHowText`). Riders sleep on these words.
import { expect, it } from 'vitest';
import { alertHowText } from '../src/core/bell-reply';

it('says once, repeatedly, or a minute before', () => {
  const zh = (gps: boolean, steps: Parameters<typeof alertHowText>[2]) => alertHowText('zh-Hant', gps, steps);
  expect(zh(false, 'once')).toBe('到站前一站通知一次，依手機的聲音設定響鈴或震動');
  expect(zh(false, 'repeated')).toBe('到站前一站連續提醒，依手機的聲音設定響鈴或震動');
  expect(zh(true, 'once')).toBe('到站前約 20 秒通知一次，依手機的聲音設定響鈴或震動');
  expect(zh(true, 'repeated')).toBe('到站前約 20 秒連續提醒，依手機的聲音設定響鈴或震動');
  expect(zh(true, 'ready-first')).toBe('約 1 分鐘前先通知，到站前再連續提醒');
  // The early step is a GPS alert's only.
  expect(zh(false, 'ready-first')).toBe(zh(false, 'repeated'));
  const sound = ' Sound and vibration follow your phone’s settings.';
  expect(alertHowText('en', false, 'repeated')).toBe(`We’ll alert you repeatedly, one stop before.${sound}`);
  expect(alertHowText('en', true, 'repeated')).toBe(`We’ll alert you repeatedly, about 20 seconds before the stop.${sound}`);
});
