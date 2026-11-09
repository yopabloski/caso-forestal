import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, arrayUnion, collection, getDocs } from 'firebase/firestore';

let env;
const correo = 'ana@udd.cl';
const cursoA = 'optimizacion-a-2026-2';
const cursoB = 'optimizacion-b-2026-2';
const participante = (curso, c = correo) => `fcsCursos/${curso}/participantes/${c}`;
const lista = (curso, c = correo) => `fcsCursos/${curso}/lista/${c}`;
const respuesta = curso => `${participante(curso)}/respuestas/inicio`;
const alumno = uid => env.authenticatedContext(uid).firestore();

before(async () => { env = await initializeTestEnvironment({ projectId: 'caso-forestal-test', firestore: { rules: fs.readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 } }); });
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'fcsAdmins/profe'), { email: 'profe@udd.cl' });
    for (const curso of [cursoA, cursoB]) {
      await setDoc(doc(db, `fcsCursos/${curso}`), { nombre: curso });
      await setDoc(doc(db, `${lista(curso)}`), { correo, nombre: 'Ana', equipo: curso === cursoA ? '01' : '02' });
      await setDoc(doc(db, `fcsCursos/${curso}/config/sitio`), { aplicaciones: { inicio: { estado: 'abierta' } } });
    }
    await setDoc(doc(db, 'fcsIndiceCodigos/A-INI'), { curso: cursoA, aplicacion: 'inicio' });
    await setDoc(doc(db, 'fcsIndiceCodigos/B-INI'), { curso: cursoB, aplicacion: 'inicio' });
  });
});
const alta = (curso, codigo, uid = 'ana-device') => ({ correo, rut: '12345678-5', codigo, uids: [uid] });
const resp = (curso, codigo) => ({ aplicacion: 'inicio', equipo: curso === cursoA ? '01' : '02', codigo, estado: 'borrador', respuestas: { AE1: 3 } });

test('código resuelve solo su curso y no se puede reutilizar cruzado', async () => {
  const db = alumno('ana-device');
  await assertSucceeds(getDoc(doc(db, 'fcsIndiceCodigos/A-INI')));
  await assertFails(getDocs(collection(db, 'fcsIndiceCodigos')));
  await assertSucceeds(setDoc(doc(db, participante(cursoA)), alta(cursoA, 'A-INI')));
  await assertFails(setDoc(doc(db, participante(cursoB)), alta(cursoB, 'A-INI')));
});

test('el mismo correo puede existir en dos cursos, con consentimientos y respuestas aislados', async () => {
  const db = alumno('ana-device');
  await assertSucceeds(setDoc(doc(db, participante(cursoA)), alta(cursoA, 'A-INI')));
  await assertSucceeds(setDoc(doc(db, participante(cursoB)), alta(cursoB, 'B-INI')));
  await assertSucceeds(setDoc(doc(db, respuesta(cursoA)), resp(cursoA, 'A-INI')));
  await assertSucceeds(setDoc(doc(db, respuesta(cursoB)), resp(cursoB, 'B-INI')));
});

test('un segundo dispositivo solo reclama el registro con el mismo RUT', async () => {
  const primero = alumno('ana-device');
  const segundo = alumno('otro-device');
  await assertSucceeds(setDoc(doc(primero, participante(cursoA)), alta(cursoA, 'A-INI')));
  await assertFails(updateDoc(doc(segundo, participante(cursoA)), { uids: arrayUnion('otro-device'), rutIntento: '11111111-1', codigo: 'A-INI' }));
  await assertSucceeds(updateDoc(doc(segundo, participante(cursoA)), { uids: arrayUnion('otro-device'), rutIntento: '12345678-5', codigo: 'A-INI' }));
  await assertSucceeds(getDoc(doc(segundo, participante(cursoA))));
});

test('no se puede leer lista, participante o respuesta de otro curso sin pertenecer', async () => {
  const db = alumno('ana-device');
  await assertSucceeds(setDoc(doc(db, participante(cursoA)), alta(cursoA, 'A-INI')));
  await assertSucceeds(getDoc(doc(db, lista(cursoA))));
  await assertFails(getDoc(doc(db, lista(cursoB))));
  await assertFails(getDoc(doc(db, participante(cursoB))));
  await assertFails(getDocs(collection(db, `fcsCursos/${cursoA}/lista`)));
});

test('el docente administra ambos cursos y el estudiante no enumera cursos', async () => {
  const estudiante = alumno('ana-device');
  const profe = env.authenticatedContext('profe').firestore();
  await assertFails(getDocs(collection(estudiante, 'fcsCursos')));
  await assertSucceeds(getDocs(collection(profe, 'fcsCursos')));
  await assertSucceeds(setDoc(doc(profe, `fcsCursos/${cursoB}/privado/recurso-verificador`), { ubicacion: 'functions/verificador/privado/curso-b' }));
});

test('los registros del verificador se guardan y se leen por curso', async () => {
  const estudiante = alumno('ana-device');
  const profe = env.authenticatedContext('profe').firestore();
  await assertSucceeds(setDoc(doc(profe, `fcsCursos/${cursoA}/verificaciones/intento-a`), { equipo: '01', valida: true }));
  await assertSucceeds(setDoc(doc(profe, `fcsCursos/${cursoB}/verificaciones/intento-b`), { equipo: '02', valida: false }));
  await assertFails(getDoc(doc(estudiante, `fcsCursos/${cursoA}/verificaciones/intento-a`)));
  await assertSucceeds(getDoc(doc(profe, `fcsCursos/${cursoA}/verificaciones/intento-a`)));
  await assertSucceeds(getDoc(doc(profe, `fcsCursos/${cursoB}/verificaciones/intento-b`)));
});

// ---------- Auto y coevaluación: hora de cierre y plazo individual ----------
const coev = `${participante(cursoA)}/respuestas/coev1`;
const respCoev = (estado = 'borrador') => ({ aplicacion: 'coev1', equipo: '01', codigo: 'A-CO1', estado, evaluaciones: { [correo]: { nota: 6 } }, comentario: '' });
async function prepararCoev(cierreMs, prorrogaMs = null) {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, `fcsCursos/${cursoA}/config/sitio`), { aplicaciones: { inicio: { estado: 'abierta' }, coev1: { estado: 'abierta', cierreMs } } });
    await setDoc(doc(db, 'fcsIndiceCodigos/A-CO1'), { curso: cursoA, aplicacion: 'coev1' });
    await setDoc(doc(db, participante(cursoA)), { ...alta(cursoA, 'A-CO1'), ...(prorrogaMs ? { prorrogas: { coev1: prorrogaMs } } : {}) });
  });
}

test('coevaluación: se guarda y envía antes del cierre; enviada queda bloqueada', async () => {
  await prepararCoev(Date.now() + 3600e3);
  const db = alumno('ana-device');
  await assertSucceeds(setDoc(doc(db, coev), respCoev()));
  await assertSucceeds(setDoc(doc(db, coev), respCoev('enviado')));
  await assertFails(setDoc(doc(db, coev), respCoev('borrador')));
});

test('coevaluación: la foto de equipo de la entrega prevalece sobre la lista vigente', async () => {
  await prepararCoev(Date.now() + 3600e3);
  await env.withSecurityRulesDisabled(async ctx => {
    await updateDoc(doc(ctx.firestore(), lista(cursoA)), { equipo: '13', equiposCoev: { coev1: '01', coev2: '13' } });
  });
  const db = alumno('ana-device');
  // E1 conserva el equipo histórico 01, aunque la lista vigente ya sea 13.
  await assertSucceeds(setDoc(doc(db, coev), respCoev()));
  // La misma regla rechaza un intento con el equipo vigente en una E1 histórica.
  await assertFails(setDoc(doc(db, coev), { ...respCoev(), equipo: '13' }));
});

test('coevaluación: después de la hora de cierre no se puede guardar', async () => {
  await prepararCoev(Date.now() - 60e3);
  await assertFails(setDoc(doc(alumno('ana-device'), coev), respCoev()));
});

test('coevaluación: un plazo individual vigente permite responder después del cierre', async () => {
  await prepararCoev(Date.now() - 60e3, Date.now() + 3600e3);
  await assertSucceeds(setDoc(doc(alumno('ana-device'), coev), respCoev('enviado')));
});

test('coevaluación: un plazo individual vencido no sirve', async () => {
  await prepararCoev(Date.now() - 3600e3, Date.now() - 60e3);
  await assertFails(setDoc(doc(alumno('ana-device'), coev), respCoev()));
});

test('coevaluación: el estudiante no puede darse plazo; el docente sí', async () => {
  await prepararCoev(Date.now() - 60e3);
  await assertFails(updateDoc(doc(alumno('ana-device'), participante(cursoA)), { prorrogas: { coev1: Date.now() + 3600e3 } }));
  const profe = env.authenticatedContext('profe').firestore();
  await assertSucceeds(updateDoc(doc(profe, participante(cursoA)), { 'prorrogas.coev1': Date.now() + 3600e3 }));
  await assertSucceeds(setDoc(doc(alumno('ana-device'), coev), respCoev()));
});

test('coevaluación: el estudiante lee sus compañeros solo en su ficha y no lee factores', async () => {
  await prepararCoev(Date.now() + 3600e3);
  const db = alumno('ana-device');
  await assertSucceeds(getDoc(doc(db, lista(cursoA))));
  await assertFails(getDoc(doc(db, lista(cursoA, 'bruno@udd.cl'))));
  await assertFails(getDoc(doc(db, `fcsCursos/${cursoA}/privado/coevaluacion`)));
});

test('el docente puede crear el registro de un estudiante (papel, plazo o traspaso)', async () => {
  const profe = env.authenticatedContext('profe').firestore();
  await assertSucceeds(setDoc(doc(profe, participante(cursoA, 'nuevo@udd.cl')), { correo: 'nuevo@udd.cl', uids: [], origen: 'traspaso' }));
  await assertSucceeds(setDoc(doc(profe, `${participante(cursoA, 'nuevo@udd.cl')}/respuestas/coev1`), { aplicacion: 'coev1', equipo: '01', estado: 'enviado' }));
  await assertFails(setDoc(doc(alumno('otro'), participante(cursoA, 'falso@udd.cl')), { correo: 'falso@udd.cl', uids: [] }));
});
