from skylink_bridge.commands import CommandTracker, steps_for

GUIDED = (176, [1, 4, 0, 0, 0, 0, 0])


def tracker():
    sent = []
    return CommandTracker(lambda cmd, params: sent.append((cmd, params))), sent


def only(results):
    assert len(results) == 1
    return results[0]


def armed_ok(t, now=0.5):
    """Arm = GUIDED, then ARM. Answer both with ACCEPTED."""
    assert t.on_ack(176, 0, now=now) == []
    return t.on_ack(400, 0, now=now)


# --- what we send ---------------------------------------------------------

def test_arm_is_guided_then_400():
    t, sent = tracker()
    assert t.start("arm", "a", 1, now=0.0) == []
    assert sent == [GUIDED]                                  # an armable mode first
    assert t.on_ack(176, 0, now=0.2) == []
    assert sent[-1] == (400, [1, 0, 0, 0, 0, 0, 0])
    r = only(t.on_ack(400, 0, now=0.4))
    assert r == {"request_id": "a", "client_id": 1, "action": "arm", "result": "accepted", "text": ""}
    assert t.pending is None


def test_takeoff_is_guided_then_22():
    t, sent = tracker()
    t.start("takeoff", "a", 1, now=0.0)
    assert sent == [GUIDED]
    assert t.on_ack(176, 0, now=0.5) == []
    assert sent[-1] == (22, [0, 0, 0, 0, 0, 0, 10])          # climb to 10 m
    assert only(t.on_ack(22, 0, now=1.0))["result"] == "accepted"


def test_modes():
    t, sent = tracker()
    for action in ("hold", "rtl", "land"):
        t.start(action, action, 1, now=0.0)
    t.start("disarm", "d", 1, now=0.0)
    assert sent == [
        (176, [1, 4, 0, 0, 0, 0, 0]),   # hold = GUIDED: holds height with no radio (user, 2026-12-07)
        (176, [1, 6, 0, 0, 0, 0, 0]),
        (176, [1, 9, 0, 0, 0, 0, 0]),
        (400, [0, 0, 0, 0, 0, 0, 0]),
    ]


# --- matching answers -----------------------------------------------------

def test_other_ack_is_ignored():
    t, _ = tracker()
    t.start("disarm", "a", 1, now=0.0)
    assert t.on_ack(511, 0, now=0.1) == []                   # a rate request's answer
    assert t.pending is not None
    assert only(t.on_ack(400, 0, now=0.2))["result"] == "accepted"


def test_ack_with_nothing_pending_is_ignored():
    t, _ = tracker()
    assert t.on_ack(400, 0, now=0.1) == []


def test_in_progress_keeps_waiting():
    t, _ = tracker()
    t.start("disarm", "a", 1, now=0.0)
    assert t.on_ack(400, 5, now=0.5) == []
    assert only(t.on_ack(400, 0, now=1.0))["result"] == "accepted"


def test_timeout_gives_no_answer():
    t, _ = tracker()
    t.start("disarm", "a", 1, now=0.0)
    assert t.check_timeouts(2.9) == []
    r = only(t.check_timeouts(3.1))
    assert (r["result"], r["text"]) == ("no_answer", "waited 3 s")
    assert t.pending is None
    assert t.check_timeouts(10.0) == []                      # answered once, not again


def test_second_step_has_its_own_timeout():
    t, _ = tracker()
    t.start("takeoff", "a", 1, now=0.0)
    t.on_ack(176, 0, now=2.5)
    assert t.check_timeouts(4.0) == []                       # 1.5 s into step 2
    assert only(t.check_timeouts(5.6))["result"] == "no_answer"


def test_first_step_refused_stops_the_command():
    t, sent = tracker()
    t.start("takeoff", "a", 1, now=0.0)
    t.on_text(2, "Mode change failed", now=0.3)
    r = only(t.on_ack(176, 2, now=0.5))
    assert r["result"] == "refused"
    assert len(sent) == 1                                    # NAV_TAKEOFF never sent


def test_new_command_supersedes():
    t, sent = tracker()
    t.start("takeoff", "a", 1, now=0.0)
    old = only(t.start("land", "b", 2, now=0.1))
    assert (old["request_id"], old["result"]) == ("a", "superseded")
    assert sent[-1] == (176, [1, 9, 0, 0, 0, 0, 0])
    assert t.on_ack(176, 0, now=0.2) == []                   # the first 176 ACK is takeoff's GUIDED
    r = only(t.on_ack(176, 0, now=0.3))
    assert (r["request_id"], r["client_id"], r["result"]) == ("b", 2, "accepted")


# --- the reason for a refusal ---------------------------------------------

def test_reason_sent_before_the_ack():
    t, _ = tracker()
    t.start("disarm", "a", 1, now=0.0)
    t.on_text(2, "Disarm: not landed", now=0.2)
    r = only(t.on_ack(400, 4, now=0.3))
    assert (r["result"], r["text"]) == ("refused", "FAILED: Disarm: not landed")


def test_reason_sent_after_the_ack_is_waited_for():
    """ArduPilot often sends the ACK first and its reason right after."""
    t, _ = tracker()
    t.start("disarm", "a", 1, now=0.0)
    assert t.on_ack(400, 4, now=0.3) == []                   # refused, but wait for the why
    r = only(t.on_text(2, "Arm: RTL mode not armable", now=0.35))
    assert (r["result"], r["text"]) == ("refused", "FAILED: Arm: RTL mode not armable")
    assert t.pending is None


def test_no_reason_within_half_a_second_answers_without_one():
    t, _ = tracker()
    t.start("disarm", "a", 1, now=0.0)
    assert t.on_ack(400, 2, now=0.3) == []
    assert t.check_timeouts(0.7) == []
    r = only(t.check_timeouts(0.85))
    assert (r["result"], r["text"]) == ("refused", "DENIED")


def test_text_from_before_the_command_is_not_its_reason():
    t, _ = tracker()
    t.on_text(2, "Arm: RTL mode not armable", now=0.0)      # belongs to an older command
    t.start("disarm", "b", 1, now=1.0)
    assert t.on_ack(400, 4, now=1.2) == []
    assert only(t.check_timeouts(1.8))["text"] == "FAILED"


def test_text_from_the_previous_step_is_not_the_reason():
    t, _ = tracker()
    t.start("takeoff", "a", 1, now=0.0)
    t.on_text(2, "about step 1", now=0.1)
    t.on_ack(176, 0, now=0.2)                                # step 2 starts now
    assert t.on_ack(22, 4, now=0.4) == []
    assert only(t.check_timeouts(1.0))["text"] == "step 2/2 (take off): FAILED"   # no "about step 1"


def test_info_texts_are_not_reasons():
    t, _ = tracker()
    t.start("disarm", "a", 1, now=0.0)
    t.on_text(6, "EKF3 IMU0 is using GPS", now=0.1)          # INFO: chatter, not a reason
    assert t.on_ack(400, 4, now=0.2) == []
    assert only(t.check_timeouts(0.8))["text"] == "FAILED"


def test_new_command_while_waiting_for_a_reason_reports_refused():
    t, _ = tracker()
    t.start("disarm", "a", 1, now=0.0)
    t.on_ack(400, 4, now=0.2)
    old = only(t.start("land", "b", 1, now=0.3))
    assert (old["request_id"], old["result"], old["text"]) == ("a", "refused", "FAILED")


def test_text_with_nothing_pending_is_ignored():
    t, _ = tracker()
    assert t.on_text(2, "anything", now=0.0) == []


# --- two-step commands say where they stopped (user, 2026-12-03) ------------

def test_refusal_at_step_2_names_the_step():
    t, _ = tracker()
    t.start("takeoff", "a", 1, now=0.0)
    t.on_ack(176, 0, now=0.1)                                # GUIDED: done
    t.on_text(2, "Arm motors first", now=0.2)
    r = only(t.on_ack(22, 4, now=0.3))
    assert r["text"] == "step 2/2 (take off): FAILED: Arm motors first"


def test_no_answer_at_step_1_names_the_step():
    t, _ = tracker()
    t.start("arm", "a", 1, now=0.0)
    assert only(t.check_timeouts(3.1))["text"] == "step 1/2 (switch to GUIDED): waited 3 s"


def test_one_step_commands_keep_short_texts():
    t, _ = tracker()
    t.start("land", "a", 1, now=0.0)
    t.on_text(2, "Mode change failed", now=0.1)
    assert only(t.on_ack(176, 4, now=0.2))["text"] == "FAILED: Mode change failed"


# --- a late ACK of a replaced command (review, 2026-12-03) ------------------

def test_late_ack_of_a_replaced_command_is_not_the_new_ones():
    t, _ = tracker()
    t.start("hold", "a", 1, now=0.0)                         # 176 GUIDED
    t.start("land", "b", 1, now=0.01)                        # 176 LAND, hold replaced
    assert t.on_ack(176, 4, now=0.02) == []                  # hold's FAILED: not land's
    assert t.pending.refused is None
    assert only(t.on_ack(176, 0, now=0.03))["result"] == "accepted"


def test_replaced_commands_ack_is_forgotten_after_the_timeout():
    t, _ = tracker()
    t.start("hold", "a", 1, now=0.0)
    t.start("land", "b", 1, now=0.0)                         # hold's ACK never comes
    assert only(t.check_timeouts(3.1))["result"] == "no_answer"
    t.start("rtl", "c", 1, now=4.0)
    assert only(t.on_ack(176, 0, now=4.1))["result"] == "accepted"   # not swallowed


def test_replacing_a_refused_command_expects_no_extra_ack():
    t, _ = tracker()
    t.start("disarm", "a", 1, now=0.0)
    t.on_ack(400, 4, now=0.1)                                # its ACK already came
    t.start("disarm", "b", 1, now=0.2)
    assert only(t.on_ack(400, 0, now=0.3))["result"] == "accepted"


# --- Lesson 7: start and resume -------------------------------------------------

AUTO = (176, [1, 3, 0, 0, 0, 0, 0])


def test_start_is_guided_arm_takeoff_auto():
    assert steps_for("start") == [GUIDED, (400, [1, 0, 0, 0, 0, 0, 0]),
                                  (22, [0, 0, 0, 0, 0, 0, 10]), AUTO]


def test_resume_is_auto():
    assert steps_for("resume") == [AUTO]


def test_start_refused_at_step_4_names_it():
    t, sent = tracker()
    t.start("start", "a", 1, now=0.0)
    for cmd in (176, 400, 22):
        assert t.on_ack(cmd, 0, now=0.1) == []
    assert sent[-1] == AUTO
    t.on_text(2, "Auto: Missing Takeoff Cmd", now=0.2)
    assert only(t.on_ack(176, 4, now=0.3))["text"] == (
        "step 4/4 (switch to AUTO): FAILED: Auto: Missing Takeoff Cmd")


# --- L6 minor: a replaced refusal's late reason (Lesson 7) ----------------------

def test_reason_of_a_replaced_refusal_is_not_the_new_ones():
    t, _ = tracker()
    t.start("disarm", "a", 1, now=0.0)
    t.on_ack(400, 4, now=0.2)                                # refused, its reason not here yet
    only(t.start("land", "b", 1, now=0.3))                   # replaced: "a" answered refused
    t.on_text(2, "Disarm: not landed", now=0.5)              # late: belongs to "a"
    assert t.on_ack(176, 4, now=0.6) == []
    assert only(t.check_timeouts(1.2))["text"] == "FAILED"   # no borrowed reason


def test_text_after_the_quiet_time_counts_again():
    t, _ = tracker()
    t.start("disarm", "a", 1, now=0.0)
    t.on_ack(400, 4, now=0.2)
    t.start("land", "b", 1, now=0.3)
    t.on_text(2, "Mode change failed", now=0.9)              # 0.6 s later: this one is land's
    assert only(t.on_ack(176, 4, now=1.0))["text"] == "FAILED: Mode change failed"
