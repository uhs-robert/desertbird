# Grant page

The page that `:permissions.grant <permission>` opens in a tab. Thunderbird shows its permission prompt only for a request made inside a click, so the command line cannot ask itself. The page holds one Grant button. A later command reuses the open grant tab and changes its address.

## Files

- `grant.html`, `grant.css`: the page. It loads the page key script ([`../content/`](../content/README.md)), since the window runtimes can neither run keys in it nor label it.
- `grant.ts`: reads the permission from the query, shows its words and calls `permissions.request` as the first step of the button click. A query with no known permission shows how to run the command.
- `model.ts`: the logic without the DOM, which the tests read: the permission of an address, the words per permission and the outcome of a request (granted, declined or failed).

The background reconnects the bridge when `nativeMessaging` arrives (`permissions.onAdded` in `main.ts`), so a grant needs no restart.
