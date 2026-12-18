// Progress and meal photos. Only the analysis is kept. An uploaded photo waits privately in R2 until Claude
// reads it, and is deleted as soon as Claude saves its estimate. If the browser already estimated the photo
// with the user's own key, it is never stored: only its numbers are saved. A row with an empty object_key
// has no photo, only its numbers. A photo uploaded while Claude is not connected is kept (keep = 1): it stays in
// the user's gallery until they delete it, and Claude never lists, views or deletes it.

import { HttpError, newId } from './auth.js';
import { getProfile, todayIn } from './store.js';
import { connectorStatus } from './oauth.js';

const TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_BYTES = 4 * 1024 * 1024;
const POSES = ['front', 'side', 'back'];

const toBase64 = (buffer) => { let s = ''; const b = new Uint8Array(buffer); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };

const view = (r) => ({ id: r.id, kind: r.kind, pose: r.pose, date: r.date, estimate: r.estimate ? JSON.parse(r.estimate) : null, estimated_by: r.estimated_by, kept: !!r.keep, url: r.object_key ? `/api/photo/${r.id}` : null });

export async function upload(db, env, uid, request) {
  if (!env.PHOTOS) throw new HttpError(503, 'Photo storage is not set up yet.');
  const url = new URL(request.url);
  const kind = url.searchParams.get('kind');
  const pose = url.searchParams.get('pose');
  const type = (request.headers.get('Content-Type') || '').split(';')[0];
  if (!['body', 'meal'].includes(kind)) throw new HttpError(400, 'Kind must be body or meal.');
  if (kind === 'body' && !POSES.includes(pose)) throw new HttpError(400, 'Pose must be front, side or back.');
  if (!TYPES.includes(type)) throw new HttpError(400, 'Upload a JPEG, PNG or WebP image.');
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > MAX_BYTES) throw new HttpError(400, 'The photo must be under 4 MB.');
  const profile = await getProfile(db, uid);
  const keep = (await connectorStatus(db, uid)).connected ? 0 : 1;
  const id = newId();
  const key = `${uid}/${kind}/${id}`;
  await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: type } });
  await db.prepare(`INSERT INTO photos (id, user_id, kind, pose, date, object_key, estimate, estimated_by, created_at, keep) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`)
    .bind(id, uid, kind, kind === 'body' ? pose : null, todayIn(profile.timezone), key, new Date().toISOString(), keep).run();
  return view(await db.prepare(`SELECT * FROM photos WHERE id = ?`).bind(id).first());
}

const bad = () => new HttpError(400, 'That estimate could not be saved.');
const isNum = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

// Estimates arrive from the user's browser, so check them before they are stored.
export function checkEstimate(kind, estimate) {
  if (!estimate || typeof estimate !== 'object' || Array.isArray(estimate)) throw bad();
  if (JSON.stringify(estimate).length > 2000) throw bad();
  if (estimate.unclear === true) {
    if (estimate.notes !== undefined && typeof estimate.notes !== 'string') throw bad();
    return;
  }
  if (kind === 'body') {
    if (!isNum(estimate.body_fat_low, 3, 60) || !isNum(estimate.body_fat_high, 3, 60) || estimate.body_fat_low > estimate.body_fat_high) throw bad();
    if (estimate.notes !== undefined && typeof estimate.notes !== 'string') throw bad();
  } else if (kind === 'meal') {
    if (typeof estimate.name !== 'string' || !estimate.name.trim()) throw bad();
    if (!isNum(estimate.kcal, 0, 5000) || !isNum(estimate.protein_g, 0, 500)) throw bad();
    if (estimate.items !== undefined && (!Array.isArray(estimate.items) || estimate.items.some((i) => typeof i !== 'string'))) throw bad();
    if (estimate.confidence !== undefined && !['low', 'medium', 'high'].includes(estimate.confidence)) throw bad();
  } else throw bad();
}

// A photo the browser already estimated with the user's own key: save the numbers, never the image.
export async function saveAppEstimate(db, uid, { kind, pose, estimate }) {
  if (!['body', 'meal'].includes(kind)) throw bad();
  if (kind === 'body' && !POSES.includes(pose)) throw new HttpError(400, 'Pose must be front, side or back.');
  checkEstimate(kind, estimate);
  const profile = await getProfile(db, uid);
  const id = newId();
  await db.prepare(`INSERT INTO photos (id, user_id, kind, pose, date, object_key, estimate, estimated_by, created_at) VALUES (?, ?, ?, ?, ?, '', ?, 'app', ?)`)
    .bind(id, uid, kind, kind === 'body' ? pose : null, todayIn(profile.timezone), JSON.stringify(estimate), new Date().toISOString()).run();
  return view(await db.prepare(`SELECT * FROM photos WHERE id = ?`).bind(id).first());
}

export async function listPhotos(db, uid, kind, limit = 60) {
  const q = kind ? db.prepare(`SELECT * FROM photos WHERE user_id = ? AND kind = ? ORDER BY created_at DESC LIMIT ?`).bind(uid, kind, limit) : db.prepare(`SELECT * FROM photos WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`).bind(uid, limit);
  return (await q.all()).results.map(view);
}

// What Claude sees: every photo except the ones the user kept for themselves.
export async function listPhotosForClaude(db, uid, kind, limit = 60) {
  const q = kind ? db.prepare(`SELECT * FROM photos WHERE user_id = ? AND kind = ? AND keep = 0 ORDER BY created_at DESC LIMIT ?`).bind(uid, kind, limit) : db.prepare(`SELECT * FROM photos WHERE user_id = ? AND keep = 0 ORDER BY created_at DESC LIMIT ?`).bind(uid, limit);
  return (await q.all()).results.map(view);
}

async function own(db, uid, id) {
  const row = await db.prepare(`SELECT * FROM photos WHERE id = ? AND user_id = ?`).bind(id, uid).first();
  if (!row) throw new HttpError(404, 'Photo not found.');
  return row;
}

// A kept photo is not Claude's to see or delete, so it looks like any missing photo.
async function ownForClaude(db, uid, id) {
  const row = await own(db, uid, id);
  if (row.keep) throw new HttpError(404, 'Photo not found.');
  return row;
}

export async function servePhoto(db, env, uid, id) {
  const row = await own(db, uid, id);
  if (!row.object_key) throw new HttpError(404, 'This photo was deleted after it was analysed.');
  const object = env.PHOTOS && (await env.PHOTOS.get(row.object_key));
  if (!object) throw new HttpError(404, 'Photo file is missing.');
  return new Response(object.body, { headers: { 'Content-Type': object.httpMetadata?.contentType || 'image/jpeg', 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' } });
}

export async function deletePhoto(db, env, uid, id) {
  const row = await own(db, uid, id);
  if (env.PHOTOS && row.object_key) await env.PHOTOS.delete(row.object_key);
  await db.prepare(`DELETE FROM photos WHERE id = ?`).bind(id).run();
}

// For Claude: the image itself, so it can look during a review.
export async function photoForClaude(db, env, uid, id) {
  const row = await ownForClaude(db, uid, id);
  if (!row.object_key) throw new HttpError(404, 'This photo has already been analysed and deleted; only its estimate is kept.');
  const object = env.PHOTOS && (await env.PHOTOS.get(row.object_key));
  if (!object) throw new HttpError(404, 'Photo file is missing.');
  return [{ type: 'image', data: toBase64(await object.arrayBuffer()), mimeType: object.httpMetadata?.contentType || 'image/jpeg' }, { type: 'text', text: JSON.stringify(view(row)) }];
}

export async function saveEstimate(db, uid, id, input, env = {}) {
  const row = await ownForClaude(db, uid, id);
  if (!input.estimate || typeof input.estimate !== 'object') throw new HttpError(400, 'Send an estimate object.');
  // The estimate is all that is kept: the photo goes as soon as it has been read.
  if (row.object_key && env.PHOTOS) await env.PHOTOS.delete(row.object_key);
  await db.prepare(`UPDATE photos SET estimate = ?, estimated_by = 'claude', object_key = '' WHERE id = ? AND user_id = ? AND keep = 0`).bind(JSON.stringify(input.estimate).slice(0, 2000), id, uid).run();
  return view(await own(db, uid, id));
}
