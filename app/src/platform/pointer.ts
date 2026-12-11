/** Whether this device's main pointer is a finger (`(pointer: coarse)`), read once at load. Shared by the app and the GL bus layer. */
export const COARSE_POINTER = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
