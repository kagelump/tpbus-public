import { describe, expect, it } from 'vitest';
import { loadLiftRampPlates, parseLiftRampPlates, VEHICLE_LIST_MAX_AGE_MS, VEHICLE_LIST_TTL_MS } from '../src/data/vehicle-list';

const vehicle = (plate: string, liftRamp: string, lowFloor = '1') => `
        <Vehicle>
            <PlateNumb>${plate}</PlateNumb>
            <OperatorID>100</OperatorID>
            <VehicleClass>1</VehicleClass>
            <IsLowFloor>${lowFloor}</IsLowFloor>
            <HasLiftOrRamp>${liftRamp}</HasLiftOrRamp>
            <HasWifi>1</HasWifi>
        </Vehicle>`;
const list = (...v: string[]) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<BusVehicleList xmlns="https://ptx.transportdata.tw/standard/schema/">
    <UpdateTime>2026-12-13T01:15:11.245+08:00</UpdateTime>
    <UpdateInterval>86400</UpdateInterval>
    <Vehicles>${v.join('')}
    </Vehicles>
</BusVehicleList>`;

describe('parseLiftRampPlates', () => {
  it('keeps only the plates listed with a lift or ramp, whatever their floor', () => {
    const xml = list(vehicle('118-U7', '1'), vehicle('985-FN', '0'), vehicle('EAL-1978', '1', '0'), vehicle('KKA-1', ''));
    expect(parseLiftRampPlates(xml)).toEqual(['118-U7', 'EAL-1978']);
  });
  it('skips a vehicle with no plate and rejects a body that is not a vehicle list', () => {
    expect(parseLiftRampPlates(list(vehicle('', '1')))).toEqual([]);
    expect(() => parseLiftRampPlates('<BusInfo></BusInfo>')).toThrow(/BusVehicleList/);
  });
});

describe('loadLiftRampPlates', () => {
  const kv = () => {
    const m = new Map<string, unknown>();
    return {
      m,
      get: async <T>(k: string) => m.get(k) as T | undefined,
      put: async (k: string, v: unknown) => void m.set(k, v),
    };
  };
  it('downloads once, then answers from the store until the copy is a day old', async () => {
    const store = kv();
    let downloads = 0;
    const download = async () => (downloads++, ['A-1', 'B-2']);
    const at = (now: number) => loadLiftRampPlates({ key: 'k', kv: store, now, download });
    expect([...(await at(1000))!]).toEqual(['A-1', 'B-2']);
    expect((await at(1000 + VEHICLE_LIST_TTL_MS - 1))!.has('B-2')).toBe(true);
    expect(downloads).toBe(1);
    await at(1000 + VEHICLE_LIST_TTL_MS);
    expect(downloads).toBe(2);
  });
  it('falls back to a stored copy up to two weeks old when the download fails, else null', async () => {
    const store = kv();
    const fail = async (): Promise<string[]> => {
      throw new Error('offline');
    };
    expect(await loadLiftRampPlates({ key: 'k', kv: store, now: 0, download: fail })).toBeNull();
    store.m.set('k', { v: 1, at: 0, plates: ['A-1'] });
    expect([...(await loadLiftRampPlates({ key: 'k', kv: store, now: VEHICLE_LIST_MAX_AGE_MS - 1, download: fail }))!]).toEqual(['A-1']);
    expect(await loadLiftRampPlates({ key: 'k', kv: store, now: VEHICLE_LIST_MAX_AGE_MS, download: fail })).toBeNull();
  });
  it('a failing store costs only the caching', async () => {
    const broken = {
      get: async () => {
        throw new Error('quota');
      },
      put: async () => {
        throw new Error('quota');
      },
    };
    const got = await loadLiftRampPlates({ key: 'k', kv: broken, now: 0, download: async () => ['A-1'] });
    expect([...got!]).toEqual(['A-1']);
  });
  it('downloads again when the stored copy is from the future (a device clock set back)', async () => {
    const store = kv();
    store.m.set('k', { v: 1, at: 5000, plates: ['OLD'] });
    const got = await loadLiftRampPlates({ key: 'k', kv: store, now: 0, download: async () => ['NEW'] });
    expect([...got!]).toEqual(['NEW']);
  });
});
