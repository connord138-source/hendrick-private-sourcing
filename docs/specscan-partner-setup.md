# SpecScan partner setup (Hendrick)

Run these once. The key is shown only once, so have the next step ready before you start.

1. Open SpecScan's Supabase project and go to the SQL editor.
2. Create the Hendrick partner row. The migration needs the row to exist before a key can be made:

   ```sql
   insert into public.partner_sites (slug, name, daily_cap, monthly_cap)
   values ('hendrick-sourcing', 'Hendrick Private Party Sourcing', 50, 1500);
   ```

   Leave `trade_in_margin`, `purchase_margin`, `consign_fee` and the margin band columns null. Hendrick's margins live in the sourcing tool, not in SpecScan.
3. If the row already exists, set the caps instead:

   ```sql
   update public.partner_sites
      set daily_cap = 50, monthly_cap = 1500, updated_at = now()
    where slug = 'hendrick-sourcing';
   ```

4. Make the key:

   ```sql
   select public.partner_key_new('hendrick-sourcing');
   ```

5. Copy the key from the result now (it starts with `pk_specscan_`, followed by 64 hex characters). SpecScan keeps only a hash, so it cannot be shown again. Running step 4 again makes a new key and the old one stops working.
6. From the `worker` folder, store the key as a Worker secret and paste it when asked:

   ```
   npx wrangler secret put SPECSCAN_PARTNER_KEY
   ```

7. In `worker/wrangler.toml`, replace the `SPECSCAN_URL` placeholder under `[vars]` with SpecScan's backend base URL (no trailing slash, no `/v1/...`).
8. Deploy the Worker (`npx wrangler deploy` from the `worker` folder), or restart `wrangler dev`, so the new URL and secret are picked up.
9. Never put the key in the repo, in chat, or in a browser. SpecScan refuses any call that carries an `Origin` header.
10. To pause Hendrick later: `update public.partner_sites set status = 'paused' where slug = 'hendrick-sourcing';`
