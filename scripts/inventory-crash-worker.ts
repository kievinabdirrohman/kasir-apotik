import express, { type Response } from 'express';
import { createServerApp } from '../src/server/app.js';

const [, , mode, dbPath, operationId] = process.argv;
if (!dbPath || !operationId || (mode !== 'before-commit' && mode !== 'after-commit')) {
  throw new Error('Usage: inventory-crash-worker.ts <before-commit|after-commit> <dbPath> <operationId>');
}

const { app, db } = createServerApp({ dbPath });
if (mode === 'before-commit') {
  db.function('crash_inventory_transaction', () => process.exit(86));
  db.exec(`CREATE TRIGGER crash_inventory_before_commit AFTER UPDATE OF stock ON medicines
    BEGIN SELECT crash_inventory_transaction(); END`);
} else {
  const responsePrototype = (express as unknown as { response: Response }).response;
  const sendJson = responsePrototype.json;
  responsePrototype.json = function (this: Response, body: unknown) {
    const result = body as { data?: { operationId?: string } };
    if (result?.data?.operationId === operationId) process.exit(86);
    return sendJson.call(this, body);
  };
}

const server = app.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address !== 'string') process.stdout.write(`READY:${address.port}\n`);
});
