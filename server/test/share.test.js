import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { guard } from '../access.js';

const TUNNEL = 'some-words.trycloudflare.com';
const servers = [];
const serve = async (password) => {
  const app = express();
  app.use(guard(password));
  app.use((req, res) => res.json({ ok: true }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  return (path, headers, method = 'GET') => new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port: server.address().port, path, method, headers }, (res) => {
      res.resume();
      resolve(res);
    }).on('error', reject).end();
  });
};
const login = (password) => ({ Authorization: `Basic ${Buffer.from(`friend:${password}`).toString('base64')}` });
let shared;
let closed;

before(async () => { [shared, closed] = [await serve('right-one'), await serve()]; });
after(() => { for (const server of servers) server.close(); });

test('without sharing nobody gets in from outside, whatever they send', async () => {
  for (const headers of [{ Host: TUNNEL }, { Host: TUNNEL, ...login('right-one') }, { Host: TUNNEL, ...login('') }, { Host: TUNNEL, ...login('undefined') }]) {
    assert.equal((await closed('/', headers)).statusCode, 403);
  }
  assert.equal((await closed('/', { Host: 'localhost:3001' })).statusCode, 200);
});

test('while sharing the browser asks for the password, but not on this computer', async () => {
  const asked = await shared('/', { Host: TUNNEL });
  assert.equal(asked.statusCode, 401);
  assert.match(asked.headers['www-authenticate'], /^Basic/);
  assert.equal((await shared('/', { Host: TUNNEL, ...login('wrong') })).statusCode, 401);
  assert.equal((await shared('/', { Host: TUNNEL, Authorization: 'Basic %%%' })).statusCode, 401);
  assert.equal((await shared('/api/sessions', { Host: TUNNEL, ...login('right-one') })).statusCode, 200);
  assert.equal((await shared('/', { Host: 'localhost:3001' })).statusCode, 200);
});

test('what comes through a tunnel cannot pretend to be this computer', async () => {
  for (const headers of [{ 'Cf-Connecting-Ip': '1.2.3.4' }, { 'X-Forwarded-For': '1.2.3.4' }]) {
    assert.equal((await shared('/', { Host: 'localhost:3001', ...headers })).statusCode, 401);
    assert.equal((await closed('/', { Host: 'localhost:3001', ...headers })).statusCode, 403);
  }
});

test('a friend can use the app, but not touch the key, and other websites cannot use their login', async () => {
  const friend = { Host: TUNNEL, ...login('right-one') };
  assert.equal((await shared('/api/sessions', { ...friend, Origin: `https://${TUNNEL}` }, 'POST')).statusCode, 200);
  assert.equal((await shared('/api/sessions', { ...friend, Origin: 'https://evil.example' }, 'POST')).statusCode, 403);
  for (const path of ['/api/config/api-key', '/API/config/api-key/', '/api//config/api-key', '/api/config/api%2Dkey', '/mcp/secret']) {
    for (const method of ['POST', 'DELETE']) assert.equal((await shared(path, friend, method)).statusCode, 403, path);
  }
  assert.equal((await shared('/api/config/api-key', { Host: 'localhost:3001' }, 'DELETE')).statusCode, 200);
});
