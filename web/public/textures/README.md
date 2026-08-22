# Night textures

- `earth-night.jpg`, `earth-night-mercator.jpg` — NASA Earth at Night (Black
  Marble) imagery, reprojected to web mercator for the globe image overlay.
- `earth-night-mercator-bright.jpg` — derived from the mercator asset for the
  start-view globe: the raw JPEG's city lights sit in the dark end and read
  near-black from orbit. Terrain is dimmed and a golden glow is added scaled by
  the red channel (the source's terrain is pure blue, so redness isolates
  lights). Regenerate after changing the base asset:

```bash
python3 -c "
from PIL import Image
import numpy as np
src = np.asarray(Image.open('web/public/textures/earth-night-mercator.jpg').convert('RGB')).astype(float)
glow = np.clip((src[:, :, 0] - 14) / 70, 0, 1) ** 0.7
gold = np.stack([glow * 255, glow * 214, glow * 150], axis=2)
Image.fromarray(np.clip(src * 0.42 + gold, 0, 255).astype(np.uint8)).save(
    'web/public/textures/earth-night-mercator-bright.jpg', quality=88)
"
```
