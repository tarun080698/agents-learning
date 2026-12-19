import "./setup";
import { createDb, leftoverUsers, removeTestData } from "./helpers";

/*
 * Removes every row an interrupted commerce test run left on the local database (users the tests made, and their
 * trips, posts, orders and commissions). Run with: npx tsx packages/commerce/test/sweep.ts
 */
const db = createDb();
try {
  const users = await leftoverUsers(db, 0);
  const before = users.length > 0
    ? (await db<{ posts: number; published: number; profiles: number }[]>`
        select (select count(*)::int from posts where author_id in ${db(users)}) as posts,
               (select count(*)::int from posts where author_id in ${db(users)} and status = 'published') as published,
               (select count(*)::int from profiles where user_id in ${db(users)}) as profiles`)[0]
    : { posts: 0, published: 0, profiles: 0 };
  const removed = await removeTestData(db, users);
  console.log(JSON.stringify({ ...removed, ...before }));
} finally {
  await db.end();
}
