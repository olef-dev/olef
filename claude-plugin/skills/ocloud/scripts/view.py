"""Keep one managed laptop attachment and its local macOS Olef viewer together."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import select
import shutil
import signal
import subprocess
import sys
import time

DEVICE = re.compile(r'emu_[a-z0-9]{1,64}')
SERIAL = re.compile(r'127\.0\.0\.1:([1-9][0-9]{3,4})')
PANE = re.compile(r'http://127\.0\.0\.1:([1-9][0-9]{3,4})/#t=[0-9a-f]{32}')


stopping = False


class Failure(Exception):
    pass


def require(ok, message):
    if not ok:
        raise Failure(message)


def local(value, pattern):
    match = isinstance(value, str) and pattern.fullmatch(value)
    return bool(match and 1024 <= int(match[1]) <= 65535)


def attachment(row, device):
    serial = row.get('serial')
    require(row.get('connected') is True and row.get('foreground') is True
            and row.get('source') == 'laptop' and row.get('device_id') == device
            and local(serial, SERIAL), 'Unexpected laptop attachment.')
    return serial


def viewer(row, serial):
    url = row.get('viewer_url')
    require(row.get('ok') is True and row.get('cmd') == 'pane'
            and row.get('device') == serial and local(url, PANE),
            'Unexpected Olef viewer address or device.')
    return url


def alive(*children):
    if stopping:
        raise KeyboardInterrupt
    require(all(p.poll() is None for p in children), 'Attachment or viewer ended.')


@contextmanager
def process(argv, env, cwd, *, output=False):
    # Stay in Claude's task group so a forced group stop also stops every child.
    alive()
    child = subprocess.Popen(argv, cwd=cwd, env=env,
                             stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             stdout=subprocess.PIPE if output else subprocess.DEVNULL)
    try:
        alive()
        yield child
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=35)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
                raise Failure('Cleanup timed out. Check active device sessions.') from None
        if child.stdout:
            child.stdout.close()


def record(child, seconds, message, *others):
    # Bound partial lines and never send child output or exception details to chat.
    end = time.monotonic() + seconds
    data = bytearray()
    while time.monotonic() < end and len(data) < 8192:
        alive(*others)
        if select.select([child.stdout], [], [], .2)[0]:
            part = os.read(child.stdout.fileno(), 8192-len(data))
            if not part:
                break
            data.extend(part)
            if b'\n' in data:
                row = json.loads(data.split(b'\n', 1)[0])
                require(isinstance(row, dict), message)
                alive(child, *others)
                return row
    raise Failure(message)


def open_local(url, env, cwd):
    # Pass the capability to Launch Services via stdin, never argv or a file.
    require(local(url, PANE), 'Invalid local viewer.')
    script = """ObjC.import('AppKit');
    if (!$.NSWorkspace.sharedWorkspace.openURL($.NSURL.URLWithString(%s)))
        throw Error('Open failed');
    """ % json.dumps(url)
    subprocess.run(['/usr/bin/osascript', '-l', 'JavaScript', '-'], input=script.encode(),
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env, cwd=cwd,
                   check=True, timeout=10)


def view(device, attach, olef, env, cwd):
    require(DEVICE.fullmatch(device), 'Expected a managed emu_ device ID.')
    private = {k: v for k, v in env.items() if k in (
        'HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'ANDROID_HOME',
        'ANDROID_SDK_ROOT', 'OLEF_AUTHORITY_DIR', 'OLEF_REDACT')}
    print('ADB polling keeps a running device active. Local processes can control it. '
          'Check your ADB key on the device if prompted.', flush=True)
    with process(attach, env, cwd, output=True) as link:
        row = record(link, 130, 'Attach failed. Check pilot login, device state and key approval.')
        serial = attachment(row, device)
        cmd = [olef, '-d', serial]
        with process([*cmd, 'connect'], private, cwd) as connect:
            deadline = time.monotonic() + 90
            while connect.poll() is None:
                alive(link)
                require(time.monotonic() < deadline, 'Olef connection timed out.')
                time.sleep(.2)
            require(connect.returncode == 0, 'Olef could not connect to this attachment.')
        alive(link)
        with process([*cmd, 'pane'], private, cwd, output=True) as pane:
            url = viewer(record(pane, 60, 'Olef could not start its viewer.', link), serial)
            alive(link, pane)
            open_local(url, private, cwd)
            alive(link, pane)
            print(json.dumps(dict(device_id=device, serial=serial, viewer_opened=True)), flush=True)
            print('Stop this task to close the viewer and laptop link. '
                  'The cloud device continues running.', flush=True)
            while True:
                alive(link, pane)
                time.sleep(.25)


def local_environment(source, path):
    # In particular, never inherit remote ADB servers, project targets, public
    # viewer proxies, login overrides or agent credentials from the shell.
    names = ('HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'ANDROID_HOME',
             'ANDROID_SDK_ROOT', 'OLEF_AUTHORITY_DIR', 'OLEF_REDACT',
             'XDG_CONFIG_HOME', 'OLEF_CONFIG_DIR')
    return dict({k: source[k] for k in names if k in source}, PATH=path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('device')
    parser.add_argument('--pilot', action='store_true', help='Use ~/.local/bin/ocloud-pilot')
    args = parser.parse_args()
    require(sys.platform == 'darwin', 'Use the manual attachment steps on this platform.')
    require(DEVICE.fullmatch(args.device), 'Expected a managed emu_ device ID.')
    require(not os.getenv('OLEF_TOKEN') and not os.getenv('OLEF_CONTROL_URL'),
            'The viewer needs a saved login. Use manual attach for an environment login.')
    home = Path.home()
    path = os.pathsep.join(p for p in os.get_exec_path() if os.path.isabs(p))
    env = local_environment(os.environ, path)
    cloud = str(home/'.local/bin/ocloud-pilot') if args.pilot else shutil.which('ocloud', path=path)
    olef = shutil.which('olef', path=path)
    require(cloud and os.access(cloud, os.X_OK) and olef and shutil.which('adb', path=path),
            'Install ocloud, olef and Android platform-tools first.')
    # Always use the saved installation and login. No caller-supplied origin or token.
    command = [cloud, 'emulator', 'attach', args.device, '--laptop', '--json']
    view(args.device, command, olef, env, home)


def stop(*_):
    # A signal may arrive during spawn or cleanup. Let both finish.
    global stopping
    stopping = True


if __name__ == '__main__':
    for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, stop)
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
    except Failure as error:
        sys.exit(str(error))
    except Exception:
        sys.exit('Unable to open the managed viewer. Check the local installation.')
