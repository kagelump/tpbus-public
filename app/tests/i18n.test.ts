import { describe, expect, it } from 'vitest';
import { longRouteName, nameFor, routeNameText } from '../src/core/i18n';

describe('route names', () => {
  it('sets the English branch off the number', () => {
    expect(routeNameText('en', '307西藏三民', '307Xizang Sanmin')).toBe('307 Xizang Sanmin');
    expect(routeNameText('en', '265區', '265Shuttle')).toBe('265 Shuttle');
    expect(routeNameText('en', '617副', '617Sub.')).toBe('617 Sub.');
    expect(routeNameText('en', '紅3區', 'R3Shuttle')).toBe('R3 Shuttle');
    expect(routeNameText('en', '260區二', '260Shuttle B')).toBe('260 Shuttle B');
    expect(routeNameText('en', '0東', '0East')).toBe('0 East');
    // A romanised name the feed starts in lower case is capitalised; Chinese and codes are untouched.
    expect(routeNameText('en', '林口－捷運忠孝敦化站', 'linkou–MRT Zhongxiao Dunhua')).toBe('Linkou–MRT Zhongxiao Dunhua');
    expect(routeNameText('zh-Hant', '林口－捷運忠孝敦化站', 'linkou–MRT Zhongxiao Dunhua')).toBe('林口－捷運忠孝敦化站');
    expect(routeNameText('en', 'x', 'linkou')).toBe('Linkou');
    // Only a leading all-lower-case word: a name meant to start in lower case keeps it.
    expect(routeNameText('en', 'x', 'iBus Loop')).toBe('iBus Loop');
  });

  it('keeps letter codes on the number and leaves other names alone', () => {
    for (const n of ['261B', '606CB', 'BR20B', '204NH', '617', 'Blue 5', 'Maokong Left Line']) expect(routeNameText('en', 'x', n)).toBe(n);
  });

  it('is nameFor otherwise: Chinese as is, and the Chinese name when the feed has no English', () => {
    expect(routeNameText('zh-Hant', '307西藏三民', '307Xizang Sanmin')).toBe('307西藏三民');
    expect(routeNameText('en', '307西藏三民', '')).toBe(nameFor('en', '307西藏三民', ''));
  });
});

describe('longRouteName: names that leave the badge', () => {
  it('is a code past six characters, not a number with words after it', () => {
    for (const n of ['Linkou–MRT Zhongxiao Dunhua', '林口－捷運忠孝敦化站', '307 Xizang Sanmin', 'Renai Metro Bus'])
      expect(longRouteName(n)).toBe(true);
    for (const n of ['232 Express', 'R3 Shuttle', '內湖幹線區1', '藍5', 'Blue 5']) expect(longRouteName(n)).toBe(false);
  });
});
