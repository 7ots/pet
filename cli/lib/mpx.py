#!/usr/bin/env python3
"""
The ot's own mouse and keyboard on your X11 screen (MPX, control.target = "cursor"), driven by cli/lib/mpx.mjs.

xinput create-master gives a second cursor and keyboard focus ("<name> pointer/keyboard") with their own XTEST
slaves. xdotool can only drive the core ones (yours), so this talks to Xlib directly (ctypes, no dependency):
XIWarpPointer moves the ot's cursor and XTestFakeDevice{Button,Key}Event press on its XTEST devices. Your
cursor and your keyboard focus stay where they are.

One JSON command per stdin line → one JSON answer per stdout line:
  {"op":"move","x":1,"y":2} · {"op":"button","b":1,"down":true} · {"op":"keys","keys":"ctrl+l"} ·
  {"op":"type","text":"hola\\n"} · {"op":"where"} → {"ok":true,"x":..,"y":..,"app":"Class — title"}
argv: pointer-master-id xtest-pointer-id xtest-keyboard-id
"""
import ctypes
import ctypes.util
import json
import sys
import time

V = ctypes.c_void_p
UL = ctypes.c_ulong


def lib(name):
    path = ctypes.util.find_library(name)
    if not path:
        print(json.dumps({"ok": False, "err": f"lib{name} missing"}), flush=True)
        sys.exit(2)
    return ctypes.CDLL(path)


X, Xi, Xt = lib("X11"), lib("Xi"), lib("Xtst")
X.XOpenDisplay.restype = V
X.XOpenDisplay.argtypes = [ctypes.c_char_p]
X.XDefaultRootWindow.restype = UL
X.XDefaultRootWindow.argtypes = [V]
X.XSync.argtypes = [V, ctypes.c_int]
X.XKeysymToKeycode.restype = ctypes.c_ubyte
X.XKeysymToKeycode.argtypes = [V, UL]
X.XStringToKeysym.restype = UL
X.XStringToKeysym.argtypes = [ctypes.c_char_p]
X.XkbKeycodeToKeysym.restype = UL
X.XkbKeycodeToKeysym.argtypes = [V, ctypes.c_ubyte, ctypes.c_int, ctypes.c_int]
X.XDisplayKeycodes.argtypes = [V, ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int)]
X.XGetKeyboardMapping.restype = ctypes.POINTER(UL)
X.XGetKeyboardMapping.argtypes = [V, ctypes.c_ubyte, ctypes.c_int, ctypes.POINTER(ctypes.c_int)]
X.XFree.argtypes = [V]
X.XChangeKeyboardMapping.argtypes = [V, ctypes.c_int, ctypes.c_int, ctypes.POINTER(UL), ctypes.c_int]
X.XQueryTree.argtypes = [V, UL, ctypes.POINTER(UL), ctypes.POINTER(UL), ctypes.POINTER(ctypes.POINTER(UL)), ctypes.POINTER(ctypes.c_uint)]
X.XFetchName.argtypes = [V, UL, ctypes.POINTER(ctypes.c_char_p)]


class ClassHint(ctypes.Structure):
    _fields_ = [("res_name", ctypes.c_char_p), ("res_class", ctypes.c_char_p)]


X.XGetClassHint.argtypes = [V, UL, ctypes.POINTER(ClassHint)]
Xi.XIWarpPointer.argtypes = [V, ctypes.c_int, UL, UL, ctypes.c_double, ctypes.c_double, ctypes.c_uint, ctypes.c_uint, ctypes.c_double, ctypes.c_double]
Xi.XOpenDevice.restype = V
Xi.XOpenDevice.argtypes = [V, UL]
Xi.XChangeDeviceKeyMapping.argtypes = [V, V, ctypes.c_int, ctypes.c_int, ctypes.POINTER(UL), ctypes.c_int]


class Mods(ctypes.Structure):
    _fields_ = [("base", ctypes.c_int), ("latched", ctypes.c_int), ("locked", ctypes.c_int), ("effective", ctypes.c_int)]


class Buttons(ctypes.Structure):
    _fields_ = [("mask_len", ctypes.c_int), ("mask", V)]


D = ctypes.c_double
Xi.XIQueryPointer.argtypes = [V, ctypes.c_int, UL, ctypes.POINTER(UL), ctypes.POINTER(UL), ctypes.POINTER(D), ctypes.POINTER(D), ctypes.POINTER(D), ctypes.POINTER(D), ctypes.POINTER(Buttons), ctypes.POINTER(Mods), ctypes.POINTER(Mods)]
Xt.XTestFakeDeviceButtonEvent.argtypes = [V, V, ctypes.c_uint, ctypes.c_int, V, ctypes.c_int, UL]
Xt.XTestFakeDeviceKeyEvent.argtypes = [V, V, ctypes.c_uint, ctypes.c_int, V, ctypes.c_int, UL]

d = X.XOpenDisplay(None)
if not d:
    print(json.dumps({"ok": False, "err": "no X display"}), flush=True)
    sys.exit(2)
root = X.XDefaultRootWindow(d)
master, ptr_id, kbd_id = (int(a) for a in sys.argv[1:4])
ptr, kbd = Xi.XOpenDevice(d, ptr_id), Xi.XOpenDevice(d, kbd_id)
if not ptr or not kbd:
    print(json.dumps({"ok": False, "err": "cannot open the 7ots devices"}), flush=True)
    sys.exit(2)


def sync():
    X.XSync(d, 0)


def move(x, y):
    Xi.XIWarpPointer(d, master, 0, root, 0, 0, 0, 0, float(x), float(y))
    sync()


def button(b, down):
    Xt.XTestFakeDeviceButtonEvent(d, ptr, int(b), 1 if down else 0, None, 0, 0)
    sync()


def key(kc, down):
    Xt.XTestFakeDeviceKeyEvent(d, kbd, kc, 1 if down else 0, None, 0, 0)
    sync()


KS = lambda name: X.XStringToKeysym(name.encode())  # noqa: E731
SHIFT = X.XKeysymToKeycode(d, KS("Shift_L"))
LEVEL3 = X.XKeysymToKeycode(d, KS("ISO_Level3_Shift"))
NAMES = {"ctrl": "Control_L", "control": "Control_L", "alt": "Alt_L", "shift": "Shift_L", "super": "Super_L", "win": "Super_L", "cmd": "Super_L", "meta": "Super_L",
         "enter": "Return", "return": "Return", "esc": "Escape", "escape": "Escape", "tab": "Tab", "backspace": "BackSpace", "delete": "Delete", "del": "Delete",
         "space": "space", "up": "Up", "down": "Down", "left": "Left", "right": "Right", "home": "Home", "end": "End", "pageup": "Page_Up", "pagedown": "Page_Down"}


def spare():
    """A keycode with no symbols, to borrow for a character the layout lacks (as xdotool does)."""
    lo, hi = ctypes.c_int(), ctypes.c_int()
    X.XDisplayKeycodes(d, ctypes.byref(lo), ctypes.byref(hi))
    per = ctypes.c_int()
    m = X.XGetKeyboardMapping(d, lo.value, hi.value - lo.value + 1, ctypes.byref(per))
    try:
        for kc in range(hi.value, lo.value - 1, -1):
            if all(m[(kc - lo.value) * per.value + i] == 0 for i in range(per.value)):
                return kc
    finally:
        X.XFree(m)
    return 0


SPARE = spare()


def press_sym(ks):
    """Presses one keysym on the ot's keyboard, with Shift / AltGr when the layout puts it there."""
    kc = X.XKeysymToKeycode(d, ks)
    level = None
    if kc:
        for lv in range(4):
            if X.XkbKeycodeToKeysym(d, kc, 0, lv) == ks:
                level = lv
                break
    if kc and level is not None and (level < 2 or LEVEL3):
        mods = [m for m, on in ((SHIFT, level in (1, 3)), (LEVEL3, level >= 2)) if on]
        for m in mods:
            key(m, True)
        key(kc, True)
        key(kc, False)
        for m in reversed(mods):
            key(m, False)
        return True
    if not SPARE:
        return False
    # the core map and the ot's device both get the borrowed symbol, then give it back
    syms = (UL * 2)(ks, ks)
    X.XChangeKeyboardMapping(d, SPARE, 2, syms, 1)
    Xi.XChangeDeviceKeyMapping(d, kbd, SPARE, 2, syms, 1)
    sync()
    time.sleep(0.05)
    key(SPARE, True)
    key(SPARE, False)
    time.sleep(0.05)
    X.XChangeKeyboardMapping(d, SPARE, 2, (UL * 2)(0, 0), 1)
    Xi.XChangeDeviceKeyMapping(d, kbd, SPARE, 2, (UL * 2)(0, 0), 1)
    sync()
    return True


def type_text(text):
    missed = 0
    for ch in text:
        if ch == "\n":
            ks = KS("Return")
        elif ch == "\t":
            ks = KS("Tab")
        else:
            o = ord(ch)
            ks = o if (0x20 <= o <= 0x7E or 0xA0 <= o <= 0xFF) else 0x01000000 | o
        if not press_sym(ks):
            missed += 1
        time.sleep(0.012)
    return missed


def keys(combo):
    codes = []
    for part in combo.split("+"):
        name = NAMES.get(part.lower(), part)
        ks = KS(name) or KS(name.lower())
        kc = X.XKeysymToKeycode(d, ks) if ks else 0
        if not kc:
            return f"unknown key {part}"
        codes.append(kc)
    for kc in codes:
        key(kc, True)
    for kc in reversed(codes):
        key(kc, False)
    return None


def name_of(w, depth=0):
    """Class — title of the window under the ot's cursor (the frame's client, a level or two down)."""
    hint = ClassHint()
    if X.XGetClassHint(d, w, ctypes.byref(hint)) and hint.res_class:
        title = ctypes.c_char_p()
        X.XFetchName(d, w, ctypes.byref(title))
        return f"{hint.res_class.decode(errors='replace')} — {(title.value or b'').decode(errors='replace')}"
    if depth >= 3:
        return ""
    r, p, kids, n = UL(), UL(), ctypes.POINTER(UL)(), ctypes.c_uint()
    if not X.XQueryTree(d, w, ctypes.byref(r), ctypes.byref(p), ctypes.byref(kids), ctypes.byref(n)):
        return ""
    found = ""
    for i in range(n.value - 1, -1, -1):
        found = name_of(kids[i], depth + 1)
        if found:
            break
    if kids:
        X.XFree(kids)
    return found


def where():
    r, c = UL(), UL()
    rx, ry, wx, wy = D(), D(), D(), D()
    b, m, g = Buttons(), Mods(), Mods()
    Xi.XIQueryPointer(d, master, root, ctypes.byref(r), ctypes.byref(c), ctypes.byref(rx), ctypes.byref(ry), ctypes.byref(wx), ctypes.byref(wy), ctypes.byref(b), ctypes.byref(m), ctypes.byref(g))
    return {"x": int(rx.value), "y": int(ry.value), "app": name_of(c.value) if c.value else ""}


print(json.dumps({"ok": True, "ready": True}), flush=True)
for line in sys.stdin:
    try:
        c = json.loads(line)
        op = c.get("op")
        if op == "move":
            move(c["x"], c["y"])
            out = {"ok": True}
        elif op == "button":
            button(c["b"], c.get("down"))
            out = {"ok": True}
        elif op == "keys":
            err = keys(str(c["keys"]))
            out = {"ok": not err, "err": err}
        elif op == "type":
            missed = type_text(str(c["text"]))
            out = {"ok": True, "missed": missed}
        elif op == "where":
            out = {"ok": True, **where()}
        else:
            out = {"ok": False, "err": f"unknown op {op}"}
    except Exception as e:  # one bad command must not kill the cursor
        out = {"ok": False, "err": str(e)[:200]}
    print(json.dumps(out), flush=True)

# stdin closed (the ot is done, or the pet died): the second cursor goes away with it
import subprocess  # noqa: E402

subprocess.run(["xinput", "remove-master", str(master)], capture_output=True)
