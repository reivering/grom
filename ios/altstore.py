#!/usr/bin/env python3
"""Prints the app feed for SideStore and AltStore, which renew the iPhone app every 7 days and update it.

Usage: altstore.py grom-ios.ipa > altstore.json
Version and permissions come from the IPA itself: the stores refuse an app that does not match its feed.
"""
import datetime
import json
import os
import plistlib
import sys
import zipfile

ipa = sys.argv[1]
with zipfile.ZipFile(ipa) as z:
    info = plistlib.loads(z.read("Payload/Grom.app/Info.plist"))
version = info["CFBundleShortVersionString"]
repo = "https://github.com/reivering/grom"
icon = "https://raw.githubusercontent.com/reivering/grom/main/assets/icon-1024.png"

json.dump({
    "name": "Grom",
    "identifier": "lol.cyril.grom.source",
    "iconURL": icon,
    "website": repo,
    "apps": [{
        "name": "Grom",
        "bundleIdentifier": info["CFBundleIdentifier"],
        "developerName": "reivering",
        "subtitle": "Free music player",
        "localizedDescription": "Open it, press Just play music. No server needed. Or connect to your own Grom server to keep your playlists in sync.",
        "iconURL": icon,
        "tintColor": "#000000",
        "category": "entertainment",
        "versions": [{
            "version": version,
            "buildVersion": info["CFBundleVersion"],
            "date": datetime.date.today().isoformat(),
            "downloadURL": f"{repo}/releases/download/v{version}/grom-ios.ipa",
            "size": os.path.getsize(ipa),
            "minOSVersion": info["MinimumOSVersion"],
        }],
        "appPermissions": {
            "entitlements": [],
            "privacy": {k: v for k, v in info.items() if k.endswith("UsageDescription")},
        },
    }],
    "news": [],
}, sys.stdout, indent=2)
