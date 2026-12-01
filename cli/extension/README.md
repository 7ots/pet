# 7ots extension

Lets your ot use websites **with your sessions**, in a Chrome window of its own (Ajustes → Permisos → Usar tu computador → «La web, en tu Chrome»). See `docs/CONTROL.md`.

Install: `chrome://extensions` → Developer mode → **Load unpacked** → this folder (settings → Use your computer shows its path). Then click the 7ots icon → **Connect to my ot** and say yes in its bubble.

It talks only to the pet on `http://127.0.0.1:7717`, only after that pairing, and only drives the window it opened (`chrome.debugger`, so Chrome shows its «started debugging» bar while it works).

Derived from the Orquesta browser extension (MIT): same approach, real tabs through `chrome.debugger` and real input events, reduced to the pet's control loop.
