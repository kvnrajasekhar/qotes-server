# Profile quote counts

`User.stats.quoteCount` is the number of stored Quote documents owned by that
user, including requotes and system-hidden quotes. Deleting a document reduces
the count; hiding it does not. Imported quotes without a creator do not count
toward a user. This total is not the number visible to a specific viewer.

Creation previously inserted a quote without incrementing the user's count.
Creation and deletion now update it in the same MongoDB transaction. Quote
events invalidate profile/stat caches; the cache helper now deletes the actual
profile/stat keys rather than relying on a prefix that did not match them.

Existing records need a one-time reconciliation after deploying the fixed API.
No quotes need to be deleted or recreated.

```powershell
# Read-only audit using MONGO_URI from .env
node scripts/repair-quote-counts.cjs

# Audit one account, using its real MongoDB user _id
node scripts/repair-quote-counts.cjs --user=USER_OBJECT_ID

# After deployment, repair one account and invalidate profile/stat + search caches
node scripts/repair-quote-counts.cjs --user=USER_OBJECT_ID --apply

# Or reconcile every account
node scripts/repair-quote-counts.cjs --apply
```

Apply mode requires transaction-capable MongoDB and REDIS_URL. Each account's
count is recomputed under a transaction sharing the user write lock with API
quote writes. Deploy the fixed API first: old writers and manual/import writes
that bypass the counter can reintroduce drift. Running apply again is safe.
If Redis invalidation fails after a database commit, rerun to clear stale keys.
The mobile app must also refresh its profile query after create/delete.
