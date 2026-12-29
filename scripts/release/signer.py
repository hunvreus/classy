"""Sign the two tested Mac bundles with the local Developer ID and Xcode account."""

import datetime as dt
import os
import plistlib
import re
import subprocess
import tempfile
import time
from pathlib import Path

from assets import INFO

PRODUCTS = {"Editor": "app.classy.desktop", "Drive": "app.classy.drive"}


def run(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def credentials():
    identities = subprocess.check_output(["security", "find-identity", "-v", "-p", "codesigning"], text=True)
    choices = re.findall(r'"(Developer ID Application: [^"]+ \([A-Z0-9]{10}\))"', identities)
    identity = os.getenv("CLASSY_SIGN_IDENTITY") or (choices[0] if len(choices) == 1 else None)
    if identity not in choices:
        raise SystemExit("Set CLASSY_SIGN_IDENTITY to one installed Developer ID Application identity")
    team = identity[-11:-1]
    folder = Path.home() / "Library/Developer/Xcode/UserData/Provisioning Profiles"
    profiles = {}
    for file in Path(os.getenv("CLASSY_PROFILES", folder)).glob("*.provisionprofile"):
        raw = subprocess.check_output(["security", "cms", "-D", "-i", file], stderr=subprocess.DEVNULL)
        profile = plistlib.loads(raw)
        ent = profile["Entitlements"]
        if not profile.get("ProvisionsAllDevices") or ent.get("get-task-allow"):
            continue
        if team not in profile["TeamIdentifier"]:
            continue
        expiry = profile["ExpirationDate"]
        if expiry > dt.datetime.now(dt.timezone.utc).replace(tzinfo=None):
            key = ent.get("com.apple.application-identifier")
            if key not in profiles or expiry > profiles[key][0]:
                profiles[key] = (expiry, file)
    result = {}
    for bundle in PRODUCTS.values():
        for name in (bundle, bundle + ".drive"):
            if team + "." + name not in profiles:
                raise SystemExit(f"Install a valid Developer ID profile for {name} in Xcode")
            result[name] = profiles[team + "." + name][1]
    return identity, team, result


def check_bundle(app, bundle):
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    if (info["CFBundleIdentifier"] != bundle or info["ClassyDefaultServer"] != "https://app.classy.md"
            or any(info[k] != INFO[k] for k in ("CFBundleVersion", "CFBundleShortVersionString"))):
        raise ValueError(f"Unexpected app, server or version in {app}")
    for binary in ("MacOS/Classy", "MacOS/classy-sync", "PlugIns/ClassyDrive.appex/Contents/MacOS/ClassyDrive"):
        run("lipo", app / "Contents" / binary, "-verify_arch", "arm64")
    run("codesign", "--verify", "--deep", "--strict", app)
    return info


def verify(zipfile, product, team):
    with tempfile.TemporaryDirectory() as folder:
        run("ditto", "-x", "-k", zipfile, folder)
        app = Path(folder) / f"Classy {product}.app"
        for entry in (app, *app.rglob("*")):
            mode = entry.stat().st_mode
            if not mode & 0o004 or (entry.is_dir() or mode & 0o100) and not mode & 0o001:
                raise ValueError(f"App is not accessible to other users: {entry.relative_to(app)}")
        check_bundle(app, PRODUCTS[product])
        run("bash", "apps/desktop/macos/verify.sh", app, team, env=dict(os.environ, CLASSY_PRODUCT=product.lower()))


def export_notarized(archive, export):
    # An accepted upload can still be processing. Only retry that status.
    for attempt in range(41):
        with tempfile.TemporaryDirectory(dir=archive.parent) as tmp:
            try:
                run("xcodebuild", "-exportNotarizedApp", "-archivePath", archive, "-exportPath", tmp,
                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            except subprocess.CalledProcessError as error:
                message = error.output or ""
                pending = re.search(r"in progress|still processing|being processed|not yet (?:ready|notarized|complete)", message, re.I)
                if not pending or attempt == 40:
                    print(message, flush=True)
                    raise
            else:
                Path(tmp).rename(export)
                return
        print(f"Waiting for notarization of {archive.stem}", flush=True)
        time.sleep(30)


def sign(source, product, folder, creds):
    """Resume an accepted submission or a verified ZIP without another signing request."""
    identity, team, profiles = creds
    bundle = PRODUCTS[product]
    name = f"Classy {product}"
    folder.mkdir(parents=True, exist_ok=True)
    result = folder / f"Classy-{product}-macOS-arm64.zip"
    archive = folder / (name + ".xcarchive")
    export = folder / "stapled"
    if not result.exists():
        if not (folder / "submitted").exists():
            if archive.exists():
                raise SystemExit(f"Unconfirmed submission. Inspect {archive} before retrying")
            # Reserve the durable archive only once the upload can actually start.
            with tempfile.TemporaryDirectory(dir=folder) as tmp:
                staging = Path(tmp) / archive.name
                app = staging / "Products/Applications" / (name + ".app")
                app.parent.mkdir(parents=True)
                run("ditto", "-x", "-k", source, app.parent)
                info = check_bundle(app, bundle)
                run("bash", "apps/desktop/macos/sign.sh", app, bundle, env=dict(
                    os.environ, CLASSY_SIGN_IDENTITY=identity, CLASSY_TEAM_ID=team,
                    CLASSY_APP_PROFILE=str(profiles[bundle]), CLASSY_PROVIDER_PROFILE=str(profiles[bundle + ".drive"])))
                props = dict(ApplicationPath="Applications/" + app.name, CFBundleIdentifier=bundle,
                             CFBundleVersion=info["CFBundleVersion"], CFBundleShortVersionString=info["CFBundleShortVersionString"],
                             Architectures=["arm64"], Team=team, SigningIdentity=identity)
                (staging / "Info.plist").write_bytes(plistlib.dumps(dict(
                    ArchiveVersion=2, CreationDate=dt.datetime.now(dt.timezone.utc).replace(tzinfo=None),
                    Name=name, SchemeName=name, ApplicationProperties=props)))
                options = folder / "Submit.plist"
                options.write_bytes(plistlib.dumps(dict(destination="upload", method="developer-id", teamID=team,
                    signingStyle="automatic", stripSwiftSymbols=False, uploadSymbols=False, manageAppVersionAndBuildNumber=False)))
                staging.rename(archive)
            run("xcodebuild", "-exportArchive", "-archivePath", archive, "-exportOptionsPlist", options,
                "-exportPath", folder / "upload", "-allowProvisioningUpdates")
            (folder / "submitted").touch()
        if not export.exists():
            export_notarized(archive, export)
        app = export / (name + ".app")
        # Keep the signing cache private, but the installed app must work for every user.
        run("chmod", "-R", "a+rX", app)
        pending = folder / "pending.zip"
        run("ditto", "-c", "-k", "--keepParent", app, pending)
        verify(pending, product, team)
        pending.rename(result)
    else:
        verify(result, product, team)
    return result
