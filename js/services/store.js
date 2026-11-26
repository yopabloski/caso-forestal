// Caso Forestal · fachada. Elige Firebase o demo local al cargar; ninguna
// vista sabe cuál está activo.
// Identificador de publicación: evita mezclar módulos nuevos con una versión
// antigua que el navegador tenga en caché después de una actualización.
const REVISION = '20261126-descuentos';
import { enabled } from './firebase-config.js?rev=20261126-descuentos';

const impl = enabled ? await import(`./remote-store.js?rev=${REVISION}`) : await import(`./local-store.js?rev=${REVISION}`);

export const store = impl;
export const modo = impl.modo;
