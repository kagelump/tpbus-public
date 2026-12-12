// The stop view's body at a drop-off-only stop (core/drop-off): nobody can board here, which buses set riders down here, and a
// button to the nearest stop with a bus to board. Pure state -> HTML.
import { distanceText, dropOffRoutes, dropOffTag, nearestBoardingPlace, type DropOffRoute } from '../core/drop-off';
import { nameFor, tr, type Lang } from '../core/i18n';
import type { Id, Place, StaticIndex } from '../core/types';
import { esc } from './cards';

export interface DropOffNotice {
  routes: readonly DropOffRoute[];
  nearest: { place: Pick<Place, 'id' | 'name' | 'nameEn'>; distM: number; routes?: readonly string[] } | null;
  lang: Lang;
}

export function dropOffNoticeHtml({ routes, nearest, lang }: DropOffNotice, key = ''): string {
  // The tag is the visible cue; the sentence says the same to a screen reader, once.
  const head = `<p class="dropoff-head"><span class="dropoff-tag" aria-hidden="true">${esc(dropOffTag(lang))}</span> ${esc(
    tr(lang, '此站只能下車，不能上車。', 'Buses stop here only to let riders off.'),
  )}</p>`;
  const list = routes.length
    ? `<p class="dropoff-routes">${esc(tr(lang, '停靠下車的路線：', 'Routes that set down here: '))}${routes
        .map(r => esc(r.toward ? tr(lang, `${r.name} 往${r.toward}`, `${r.name} to ${r.toward}`) : r.name))
        .join(tr(lang, '、', ', '))}</p>`
    : '';
  const name = nearest ? nameFor(lang, nearest.place.name, nearest.place.nameEn) : '',
    via = nearest?.routes?.length ? nearest.routes.join(tr(lang, '、', ', ')) : '';
  const go = nearest
    ? `<button type="button" class="dropoff-nearest" data-board-place="${esc(nearest.place.id)}"><span class="dropoff-go">${esc(
        tr(lang, `到 ${name} 上車`, `Board at ${name}`),
      )}</span><span class="dropoff-dist">${esc(
        [via && tr(lang, `${via} 在此上車`, `${via} boards here`), distanceText(nearest.distM, lang)].filter(Boolean).join(' · '),
      )}</span><span class="dropoff-chevron" aria-hidden="true">›</span></button>`
    : '';
  return `<div class="dropoff-notice" data-for="${esc(key)}">${head}${list}${go}</div>`;
}

/** The notice for side `locationId` of the drop-off-only `place`: its routes from `index`, the nearest of `mapPlaces` to board at. */
export function dropOffNotice(index: StaticIndex, mapPlaces: readonly Place[], place: Place, locationId: Id, lang: Lang): string {
  const routes = dropOffRoutes(index, [locationId], lang);
  return dropOffNoticeHtml(
    { routes, nearest: nearestBoardingPlace(mapPlaces, place, index.visitsByLocation, routes), lang },
    `${locationId}|${lang}`, // the stop view leaves a notice painted for the same side and language
  );
}
