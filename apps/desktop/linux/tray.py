"""Optional Linux status menu. Drive continues running if the menu exits."""
import subprocess
import shutil
import threading
import webbrowser

import gi

gi.require_version('Gtk', '3.0')
gi.require_version('AyatanaAppIndicator3', '0.1')
from gi.repository import AyatanaAppIndicator3 as Indicator, GLib, Gtk
from drive import DEVICE, FOLDER, MODE, UNIT, action, mounted as is_mounted, origin, register, issues


def message(text, confirm=False):
    dialog = Gtk.MessageDialog(text='Classy Drive',
                               buttons=Gtk.ButtonsType.OK_CANCEL if confirm else Gtk.ButtonsType.CLOSE)
    dialog.format_secondary_text(text)
    result = dialog.run()
    dialog.destroy()
    return result == Gtk.ResponseType.OK


def entry(label, secret=False):
    dialog = Gtk.Dialog(title='Classy Drive')
    dialog.add_button('Cancel', Gtk.ResponseType.CANCEL)
    dialog.add_button('Connect' if secret else 'Continue', Gtk.ResponseType.OK)
    field = Gtk.Entry(visibility=not secret, width_chars=42, activates_default=True)
    box = dialog.get_content_area()
    box.set_border_width(16)
    box.set_spacing(8)
    box.add(Gtk.Label(label=label))
    box.add(field)
    dialog.set_default_response(Gtk.ResponseType.OK)
    dialog.show_all()
    value = field.get_text().strip() if dialog.run() == Gtk.ResponseType.OK else ''
    dialog.destroy()
    return value


def execute(command):
    try:
        if command == 'setup':
            value = entry('Classy server URL')
            if not value:
                return
            server = origin(value)
            webbrowser.open(server + '/settings/connections')
            token = entry('Choose Add device in Connections, then paste the device token.', True)
            if not token:
                return
            register(server, token)
            command = 'resume'
        elif command == 'disconnect' and not message(
                'Stop Drive and forget the token? Back up pending edits first. Cached copies stay on disk and will not sync after reconnecting. Revoke the device in Connections too.', True):
            return
    except (ValueError, OSError) as error:
        message(str(error))
        return

    def worker():
        try:
            if command == 'details':
                output = subprocess.run(
                    ['journalctl', '--user', '-u', UNIT, '-n', '8', '--no-pager', '-o', 'cat'],
                    capture_output=True, text=True, timeout=5)
                GLib.idle_add(message, output.stdout[-1200:] or 'No recent activity.')
            else:
                action(command)
        except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as error:
            GLib.idle_add(message, str(error))
        finally:
            GLib.idle_add(refresh_now)

    menu.set_sensitive(False)
    threading.Thread(target=worker).start()


def refresh_now():
    menu.set_sensitive(True)
    refresh()


known = {}


def review(_):
    dialog = Gtk.Dialog(title='Sync issues')
    dialog.add_button('Close', Gtk.ResponseType.CLOSE)
    dialog.add_button('Retry', Gtk.ResponseType.APPLY)
    box = dialog.get_content_area()
    box.set_border_width(12)
    box.set_spacing(8)
    for path, reason in known.items():
        row = Gtk.Box(spacing=12)
        label = Gtk.Label(label=f'{path.name} — {reason}', xalign=0)
        label.set_tooltip_text(str(path))
        row.pack_start(label, True, True, 0)
        show = Gtk.Button(label='Show local copy')
        show.connect('clicked', lambda _, folder=path.parent: subprocess.Popen(['xdg-open', str(folder)]))
        row.add(show)
        box.add(row)
    dialog.show_all()
    response = dialog.run()
    dialog.destroy()
    if response == Gtk.ResponseType.APPLY:
        execute('retry')


def refresh():
    global known
    if not menu.get_sensitive():
        return True
    connected = DEVICE.exists()
    mounted = is_mounted()
    state.set_label(('Available offline requested' if MODE.exists() else 'On demand')
                    if mounted else 'Drive stopped or starting' if connected else 'Not connected')
    current = issues() if mounted else {}
    if current:
        state.set_label('1 file couldn’t sync' if len(current) == 1 else f'{len(current)} files couldn’t sync')
        if current.keys() - known.keys() and shutil.which('notify-send'):
            subprocess.Popen(['notify-send', 'Classy Drive', state.get_label() + '. Open View issues for details.'])
    icon.set_icon_full('dialog-warning' if current else 'folder-remote', 'Classy Drive')
    known = current
    for key, button in buttons.items():
        button.set_visible({
            'issues': bool(current), 'setup': not connected, 'resume': connected and not mounted,
            'pause': connected, 'open': mounted, 'disconnect': connected,
            'offline': connected and not mounted and not MODE.exists(),
            'on-demand': connected and not mounted and MODE.exists(),
        }.get(key, True))
    return True


def start():
    global menu, buttons, state, icon
    if not Gtk.init_check()[0]:
        raise RuntimeError('No desktop display. Run classy-drive setup instead.')
    icon = Indicator.Indicator.new('classy-drive', 'folder-remote', Indicator.IndicatorCategory.APPLICATION_STATUS)
    icon.set_status(Indicator.IndicatorStatus.ACTIVE)
    menu = Gtk.Menu()
    buttons = {}
    state = Gtk.MenuItem(label='Classy Drive')
    state.set_sensitive(False)
    menu.append(state)
    for key, label in [('setup', 'Connect Drive…'), ('open', 'Open folder'), ('pause', 'Pause'),
                       ('resume', 'Resume'), ('offline', 'Make available offline'),
                       ('on-demand', 'Use on demand'), ('issues', 'View issues…'), ('details', 'Recent activity'),
                       ('disconnect', 'Disconnect…'), ('quit', 'Quit menu')]:
        button = Gtk.MenuItem(label=label)
        if key == 'issues':
            button.connect('activate', review)
        elif key == 'open':
            button.connect('activate', lambda _: subprocess.Popen(['xdg-open', str(FOLDER)]))
        elif key == 'quit':
            button.connect('activate', lambda _: Gtk.main_quit())
        else:
            button.connect('activate', lambda _, command=key: execute(command))
        buttons[key] = button
        menu.append(button)
    menu.show_all()
    refresh()
    icon.set_menu(menu)
    GLib.timeout_add_seconds(3, refresh)
    Gtk.main()
