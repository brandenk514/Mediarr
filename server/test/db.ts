import dataSource from '@server/datasource';
import { resetTestDb, seedTestDb } from '@server/utils/seedTestDb';
import { after, before, beforeEach } from 'node:test';

export function setupTestDb() {
  before(async () => {
    await seedTestDb();
  });
  beforeEach(async () => {
    await resetTestDb();
  });
  // Close the pool at file teardown: healthy pg sockets keep the child
  // process' event loop alive, and node:test waits for the child to exit
  // before starting the next file.
  after(async () => {
    await dataSource.destroy();
  });
}
