// Downloads and reads one city's published departures for a day off the page (4 MB of JSON a city): see departures-load.ts.
import {
  applyOperatorPlan,
  parseCityDay,
  type RawFixedRow,
  type RawOperatorPlan,
  type RawWindowRow,
  type ServiceDay,
} from '../core/timetable';
import { fetchJsonGz } from '../data/gunzip';

export interface DeparturesRequest {
  /** URL prefix of the city's feeds. */
  base: string;
  day: ServiceDay;
  /** The city also publishes the operators' plan for the next few days (Taipei). */
  operatorPlan: boolean;
}

const rows = <T>(f: { BusInfo?: T[] } | null): T[] => (Array.isArray(f?.BusInfo) ? f.BusInfo : []);

self.onmessage = async (e: MessageEvent<DeparturesRequest>) => {
  try {
    const { base, day, operatorPlan } = e.data;
    const [fixed, windows, plan] = await Promise.all([
      fetchJsonGz<{ BusInfo?: RawFixedRow[] }>(`${base}/GetTimeTable.gz`),
      fetchJsonGz<{ BusInfo?: RawWindowRow[] }>(`${base}/GetSemiTimeTable.gz`),
      // A missing or broken plan leaves the weekly tables as they are, as on the route sheet.
      operatorPlan ? fetchJsonGz<RawOperatorPlan>(`${base}/GetSpecTimeTable.gz`).catch(() => null) : null,
    ]);
    self.postMessage({ city: applyOperatorPlan(parseCityDay(rows(fixed), rows(windows), day), plan, day) });
  } catch (err) {
    self.postMessage({ error: String((err as Error)?.message ?? err) });
  }
};
