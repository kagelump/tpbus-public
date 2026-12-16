// ui/dom: the page's elements by id, one helper for the modules that look them up (each had its own copy).

/** The element with id `id`, typed as the caller expects (the page's markup is fixed: index.html). */
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
