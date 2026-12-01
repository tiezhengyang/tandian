"""Compare the live Stellar WebView bounds against Android's visible system UI.

Run with Stellar Gen in the foreground of the named test emulator (no install or launch).
"""
import argparse
from pathlib import Path
import re
import subprocess
import unittest
import xml.etree.ElementTree as ET

APP = 'com.stellargen.reels'
RECT_PATTERN = r'\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]'
SOURCE_PATTERN = re.compile(r'\btype=(statusBars|navigationBars|captionBar|displayCutout|ime) frame=' + RECT_PATTERN + r'(?: visibleFrame=\S+)? visible=true\b')
UI_DUMP = '/data/local/tmp/stellar-ui-safe-area-test.xml'


def overlap(a, b):
    return max(a[0], b[0]) < min(a[2], b[2]) and max(a[1], b[1]) < min(a[3], b[3])


class WindowSafeAreaTest(unittest.TestCase):
    def test_webview_excludes_visible_system_chrome(self):
        adb = [str(options.adb), '-s', options.serial]

        def command(*args):
            return subprocess.check_output([*adb, *args], timeout=35)

        def text(*args):
            return command(*args).decode('utf-8', 'replace')

        self.assertEqual(text('emu', 'avd', 'name').split()[0], options.avd, 'Refusing to touch a different emulator')
        activities = text('shell', 'dumpsys', 'activity', 'activities')
        self.assertTrue(any(APP + '/' in line for line in activities.splitlines() if 'topResumedActivity=' in line),
                        'Bring Stellar Gen to the foreground on the test emulator')
        displays = text('shell', 'dumpsys', 'window', 'displays')
        sources = sorted({(m[1], tuple(int(m[i]) for i in range(2, 6))) for m in SOURCE_PATTERN.finditer(displays)})
        types = {name for name, _ in sources}
        self.assertTrue({'statusBars', 'navigationBars'} <= types, f'Missing the status or navigation bar: {sources}')
        if options.expect_ime:
            self.assertIn('ime', types, 'Open the Android keyboard before running the IME check')

        text('shell', 'uiautomator', 'dump', UI_DUMP)
        try:
            tree = ET.fromstring(command('exec-out', 'cat', UI_DUMP))
        finally:
            text('shell', 'rm', '-f', UI_DUMP)
        # UIAutomator can expose the HTML document as a second WebView beneath the native one.
        outer = next((node for node in tree.iter('node')
                      if node.get('class') == 'android.webkit.WebView' and node.get('package') == APP), None)
        self.assertIsNotNone(outer, 'Expected the app WebView in the accessibility tree')
        raw = re.fullmatch(RECT_PATTERN, outer.get('bounds', ''))
        self.assertIsNotNone(raw, 'WebView did not report a rectangle')
        actual = tuple(map(int, raw.groups()))
        self.assertLess(actual[0], actual[2], 'WebView width is zero')
        self.assertLess(actual[1], actual[3], 'WebView height is zero')

        if options.screenshot:
            options.screenshot.write_bytes(command('exec-out', 'screencap', '-p'))
        interference = [(kind, rect) for kind, rect in sources if overlap(actual, rect)]
        print(f'WebView {actual}; system UI {sources}', flush=True)
        self.assertEqual(interference, [], 'Android system UI covers part of the app WebView')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--adb', required=True, type=Path)
    parser.add_argument('--serial', required=True)
    parser.add_argument('--avd', required=True)
    parser.add_argument('--expect-ime', action='store_true')
    parser.add_argument('--screenshot', type=Path)
    options = parser.parse_args()
    unittest.main(argv=[__file__], verbosity=2)
