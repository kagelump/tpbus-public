import { describe, expect, it } from 'vitest';
import { serviceSelectionMarkup } from '../src/ui/ride-service-select';

const services = [
  { value: 'tpe:P10821', name: '紅5' },
  { value: 'tpe:P157610', name: '紅5往陽明山經文大' },
];

describe('ride reminder service choice', () => {
  it('requires an explicit choice, with no default even for one service', () => {
    for (const names of [services, services.slice(0, 1)]) {
      const markup = serviceSelectionMarkup(names, [], [], undefined, 'zh-Hant');
      expect(markup).toContain('<select name="service"><option value="" disabled selected>請選擇</option>');
      expect(markup.match(/<option value="tpe:/g)).toHaveLength(names.length);
      expect(markup).not.toContain('" selected>紅5');
    }
    expect(serviceSelectionMarkup(services, [], [], 'tpe:P157610', 'zh-Hant')).toContain(
      '<option value="tpe:P157610" selected>紅5往陽明山經文大</option>',
    );
  });

  it('says honestly which services the alert covers, in both languages', () => {
    const zh = serviceSelectionMarkup(services, ['紅5往陽明山'], ['紅5區'], undefined, 'zh-Hant');
    expect(zh).toContain('請選擇您搭乘的班次');
    expect(zh).toContain('只有搭乘這些班次時才能提醒；搭乘其他班次時不會提醒，或提醒可能不正確。');
    expect(zh).toContain('不停靠：紅5往陽明山');
    expect(zh).toContain('無法提醒：紅5區');
    const en = serviceSelectionMarkup(services, ['A', 'B'], [], undefined, 'en');
    expect(en).toContain('Choose your service');
    expect(en).toContain('Select…');
    expect(en).toContain('Reminders work only on these services. On another service the alert may not come or may be wrong.');
    expect(en).toContain('Skips this stop: A, B');
    expect(en).not.toContain('No reminder on');
    expect(serviceSelectionMarkup(services, [], [], undefined, 'en')).not.toContain('Skips');
  });

  it('escapes official names and values', () => {
    const markup = serviceSelectionMarkup([{ value: 'a"b', name: '<b>x</b>' }], ['<i>'], [], undefined, 'en');
    expect(markup).toContain('value="a&quot;b"');
    expect(markup).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(markup).toContain('Skips this stop: &lt;i&gt;');
  });
});
