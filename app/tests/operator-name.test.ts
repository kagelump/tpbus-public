import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { operatorText } from '../src/core/operator-name';

describe('operatorText', () => {
  it('gives an operator its English name, and Chinese readers the source name', () => {
    expect(operatorText('en', '三重客運')).toBe('San Chung Bus');
    expect(operatorText('zh-Hant', '三重客運')).toBe('三重客運');
    expect(operatorText('en', '石門區公所')).toBe('Shimen District Office');
  });
  it('names each operator of a joint route', () => {
    expect(operatorText('en', '國光客運、光華巴士')).toBe('Kuo-Kuang Bus, Kuang-Hua Bus');
    expect(operatorText('zh-Hant', '國光客運、光華巴士')).toBe('國光客運、光華巴士');
  });
  it('keeps the source name of an operator it does not know', () => {
    expect(operatorText('en', '某某客運')).toBe('某某客運');
    expect(operatorText('en', '某某區公所')).toBe('某某區公所');
  });
  it('knows every operator in the shipped stop data', () => {
    const seed = JSON.parse(
      gunzipSync(readFileSync(fileURLToPath(new URL('../public/seed-static.json.gz', import.meta.url)))).toString(),
    ) as {
      index?: { routes: Record<string, { operator?: string }> };
      routes?: Record<string, { operator?: string }>;
    };
    const operators = new Set(
      Object.values((seed.index ?? seed).routes!)
        .map(r => r.operator)
        .filter(o => !!o),
    );
    expect(operators.size).toBeGreaterThan(10);
    expect([...operators].filter(o => /[\u3400-\u9fff]/.test(operatorText('en', o!)))).toEqual([]);
  });
});
