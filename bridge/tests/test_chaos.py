from skylink_bridge.chaos import Chaos


def rng_of(*values):
    it = iter(values)
    return lambda: next(it)


def test_off_never_drops():
    chaos = Chaos(rng=lambda: 0.0)   # even the luckiest roll keeps the packet
    assert chaos.drop(now=1.0) is False
    assert chaos.describe(now=1.0) == "off"


def test_drop_percent_uses_the_dice():
    chaos = Chaos(rng=rng_of(0.29, 0.30))
    chaos.set(drop_percent=30, cut_s=0, now=1.0)
    assert chaos.drop(now=1.0) is True     # 29 < 30
    assert chaos.drop(now=1.0) is False    # 30 is not < 30


def test_hundred_percent_drops_everything():
    chaos = Chaos(rng=lambda: 0.999)
    chaos.set(drop_percent=100, cut_s=0, now=1.0)
    assert chaos.drop(now=1.0) is True


def test_cut_drops_everything_until_it_ends():
    chaos = Chaos(rng=lambda: 0.999)
    chaos.set(drop_percent=0, cut_s=10, now=5.0)
    assert chaos.drop(now=5.0) is True
    assert chaos.drop(now=14.9) is True
    assert chaos.drop(now=15.0) is False


def test_set_replaces_the_old_state():
    chaos = Chaos(rng=lambda: 0.999)
    chaos.set(drop_percent=50, cut_s=10, now=5.0)
    chaos.set(drop_percent=0, cut_s=0, now=6.0)   # off: also ends the running cut
    assert chaos.drop(now=6.0) is False
    assert chaos.drop_percent == 0 and chaos.cut_until == 0.0


def test_cut_left_counts_down_and_never_goes_negative():
    chaos = Chaos()
    assert chaos.cut_left_s(now=1.0) == 0.0
    chaos.set(drop_percent=0, cut_s=10, now=5.0)
    assert chaos.cut_left_s(now=5.0) == 10.0
    assert chaos.cut_left_s(now=7.26) == 7.7    # rounded to 0.1
    assert chaos.cut_left_s(now=20.0) == 0.0


def test_describe_texts():
    chaos = Chaos()
    chaos.set(drop_percent=30, cut_s=0, now=1.0)
    assert chaos.describe(now=1.0) == "dropping 30 % of packets"
    chaos.set(drop_percent=0, cut_s=10, now=1.0)
    assert chaos.describe(now=1.0) == "cut for 10 s"
    chaos.set(drop_percent=30, cut_s=10, now=1.0)
    assert chaos.describe(now=1.0) == "dropping 30 % of packets, cut for 10 s"
    assert chaos.describe(now=20.0) == "dropping 30 % of packets"   # the cut is over
