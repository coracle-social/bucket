A very simple relay for testing with nostr clients. Events are kept in memory and cleared every 30 seconds.

`pnpm install && pnpm start`

Or with Docker:

```sh
docker build -t bucket .
docker run -p 4736:4736 --env-file .env bucket
```

## Configuration

Set these in the environment, or in `.env` when using `pnpm start`.

- `PORT`: the port to listen on, e.g. `4736`
- `RELAY_NAME`, `RELAY_ICON`, `RELAY_DESCRIPTION`, `RELAY_PUBKEY`: optional NIP-11 relay information
