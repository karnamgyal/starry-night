# Deploying the sky generator

`serve_starry.py` builds a 360° night panorama for an arbitrary coordinate and
serves it. It is optional: without it the site still shows every pre-baked zone,
and the panel says so. With it, clicking any cell on the map can generate a sky
on the spot.

It follows the same split as the Duriscoe backend — a static site plus a small
web service.

## Render

**Service type:** Web Service (not static).

**Build:** `pip install -r pipeline/requirements-service.txt`

**Start:** `python pipeline/serve_starry.py --host 0.0.0.0`

`PORT` is read from the environment automatically, which is what Render assigns.

**Environment:**

| Key | Why |
|---|---|
| `GOOGLE_MAPS_API_KEY` | Street View Static API — fetches the frames |
| `GEMINI_API_KEY` | relights the panorama to night |

**Then, on the static site:** set `NEXT_PUBLIC_STARRY_SERVICE_URL` to the
service's URL and rebuild. Without that variable the frontend never probes,
which is deliberate: the default target is `127.0.0.1`, and on a visitor's
machine that is their own computer.

## Recommended: reach it same-origin

Any backend failure — a 502, a rate limit, a bot challenge — reaches the
browser without a CORS header, so it is reported as *"blocked by CORS policy"*
regardless of what actually went wrong. That message is close to useless for
diagnosis, and the way to stop seeing it is to remove the cross-origin call.

On Render, add a **Rewrite** to the static site:

| Source | Destination |
|---|---|
| `/api/starry/*` | `https://<your-service>.onrender.com/*` |

Then set, on the static site:

```
NEXT_PUBLIC_STARRY_SERVICE_URL=/api/starry
```

and on the service:

```
STARRY_PUBLIC_BASE=/api/starry
```

The second one matters: without it the service still hands back absolute urls
to its own host for the generated images, so the JSON arrives same-origin but
the panorama does not.

## What to expect

A cold generation is **~40 seconds** and costs roughly **37 Street View
requests plus one Gemini image generation**. Results are cached by rounded
location, so the same corner is free afterwards.

The service holds a lock and generates one at a time. Fine for judges clicking
a few cells; it will queue under real traffic.

## The disk is ephemeral

Render's filesystem does not survive a restart, so the cache empties on every
deploy and the first click at a location pays full cost again. That is
acceptable for a demo. A persistent disk or object storage would fix it.
