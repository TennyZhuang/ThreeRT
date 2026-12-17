import unittest
if __package__:
    from . import presentation as sf
else:
    import presentation as sf


PERIOD = 16_666_666
LAYER = b"SurfaceView[dev.threert.play/dev.threert.play.MainActivity](BLAST)#888"


def rows(count, start=1):
    return [[tick*PERIOD-100, tick*PERIOD, tick*PERIOD-25] for tick in range(start, start+count)]


def capture(data):
    return dict(rows=data, refreshNs=PERIOD, polls=2, gaps=0)


def app(start, end):
    return dict(renderer="native", columns="vsyncDeltaNs,vsyncNs,draws",
                frames=[[PERIOD, start+PERIOD, 100], [end-start-PERIOD, end, 200]])


class Tests(unittest.TestCase):
    def test_preview_isolates_the_installed_package_on_android_15(self):
        other = LAYER.replace(b"play/", b"preview/")
        layers = LAYER + b"\nRequestedLayerState{" + other + b" parentId=120}"
        self.assertEqual(sf.layer_name(layers), LAYER.decode())
        self.assertEqual(sf.layer_name(layers, "dev.threert.preview"), other.decode())
        self.assertIsNone(sf.layer_name(LAYER, "dev.threert.preview"))

    def test_isolate_surface(self):
        self.assertEqual(sf.layer_name(b"unrelated\n"+LAYER+b"\nBackground for "+LAYER), LAYER.decode())
        self.assertIsNone(sf.layer_name(LAYER+b"\n"+LAYER+b"1"))
        self.assertIsNone(sf.layer_name(LAYER.replace(b"play/", b"playX/")))

    def test_pending_zero_and_malformed(self):
        period, data = sf.parse_poll(b"16666666\n0 0 0\n0 9223372036854775807 0\n1 2\n2 -1 3\n1 3 2\n")
        self.assertEqual((period, data), (PERIOD, [[1, 3, 2]]))
        self.assertEqual(sf.parse_poll(b"Permission denied"), (None, []))

    def test_deduplicate_and_detect_overrun(self):
        polls = iter([rows(4), rows(3, 4), rows(3, 10)])
        def shell(*args, **kwargs):
            if args[-1] == "--list":
                return LAYER
            self.assertEqual(args[-1], LAYER.decode())
            return (str(PERIOD)+"\n"+"\n".join(" ".join(map(str,r)) for r in next(polls))).encode()
        p = sf.Presentations(shell)
        p.poll()
        p.poll()
        self.assertEqual((len(p.rows), p.gaps), (6, 0))
        p.poll()
        self.assertEqual((len(p.rows), p.gaps), (9, 1))

    def test_refresh_switch_must_precede_the_whole_measurement(self):
        polls = iter([(PERIOD//2, rows(3)), (PERIOD, rows(5)), (PERIOD, rows(10))])

        def shell(*args, **kwargs):
            if args[-1] == "--list":
                return LAYER
            period, data = next(polls)
            return (str(period)+"\n"+"\n".join(" ".join(map(str,r)) for r in data)).encode()

        observer = sf.Presentations(shell)
        for _ in range(3):
            observer.poll()
        data = dict(capture(rows(10)), refreshChanges=observer.refresh_changes)
        self.assertEqual(data["refreshChanges"], [[5*PERIOD, PERIOD//2, PERIOD]])
        for start in [2, 5, 6]:
            score = sf.summarize_presents(app(start*PERIOD, 10*PERIOD), data)
            self.assertEqual(score["complete"], start == 6)

    def test_no_inferred_rate_when_coverage_is_incomplete(self):
        report = app(2*PERIOD, 7*PERIOD)
        for data in [capture(rows(5)), capture(rows(7, 3)), capture(rows(7)+rows(2)),
                     dict(capture(rows(10)), gaps=1), dict(capture(rows(10)), issue="poll failed")]:
            score = sf.summarize_presents(report, data)
            self.assertFalse(score["complete"])
            self.assertNotIn("fps", score)

    def test_measure_actual_not_requested_or_application_timestamps(self):
        data = capture(rows(15)[::2])
        score = sf.summarize_presents(app(2*PERIOD, 9*PERIOD), data)
        self.assertTrue(score["complete"])
        self.assertAlmostEqual(score["fps"], 30, places=4)
        self.assertEqual(score["count"], 4)
        self.assertEqual(score["misses"]["30"]["lateCount"], 0)
        self.assertEqual(score["misses"]["60"]["lateCount"], 4)
        self.assertIsNone(score["minimumPresents1s"])

    def test_minimum_includes_sliding_seconds_across_window_boundaries(self):
        data = capture(rows(46) + rows(51, 77))
        score = sf.summarize_presents(app(PERIOD, 127*PERIOD), data)
        self.assertTrue(score["complete"])
        self.assertEqual(score["minimumPresents1s"], 30)

    def test_compare_the_same_window_and_retain_the_entire_previous_stall(self):
        score = sf.summarize_presents(app(601*PERIOD, 661*PERIOD), capture(rows(1)+rows(61, 602)))
        self.assertAlmostEqual(score["windowFps"], 60, places=4)
        self.assertEqual(score["windowCount"], 60)
        self.assertAlmostEqual(score["windowLongestMs"], PERIOD*1e-6)
        self.assertAlmostEqual(score["leadMs"], PERIOD*600*1e-6)
        self.assertLess(score["fps"], 6)
        self.assertAlmostEqual(score["longestMs"], PERIOD*601*1e-6)

    def test_window_excludes_both_the_left_endpoint_and_the_following_buffer(self):
        score = sf.summarize_presents(app(PERIOD, 6*PERIOD), capture(rows(9)[::2]))
        self.assertEqual(score["windowCount"], 2)
        self.assertEqual(score["count"], 3)
        self.assertAlmostEqual(score["windowMs"], PERIOD*5*1e-6)
        self.assertAlmostEqual(score["windowLongestMs"], PERIOD*2*1e-6)

    def test_final_long_interval_is_never_trimmed_away(self):
        data = capture(rows(6)+rows(3, 606))
        score = sf.summarize_presents(app(PERIOD, 605*PERIOD), data)
        self.assertTrue(score["complete"])
        self.assertLess(score["fps"], 1)
        self.assertEqual(score["minimumPresents1s"], 0)
        self.assertAlmostEqual(score["longestMs"], PERIOD*600*1e-6)
        self.assertEqual(score["misses"]["30"]["lateCount"], 1)


if __name__ == '__main__':
    unittest.main()
