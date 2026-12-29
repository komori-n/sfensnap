"""Grammar and ownership tests that need no trained model."""

import unittest

import numpy as np

from reader import Char, audit, completed, decide, find_boards, interpret, pieces_on


def column(text, x, top, rot=False, size=0.6, p=0.99):
    """Vertical text; rotated text runs upwards."""
    step = -size if rot else size
    return [Char(x, top + i * step, size, "other" if c == "?" else c, p, rot, 1) for i, c in enumerate(text) if c != " "]


def row(text, x, y, size=0.6, p=0.99, rot=False, step=1):
    return [Char(x + i * size * step, y, size, "other" if c == "?" else c, p, rot, 1) for i, c in enumerate(text) if c != " "]


class Hands(unittest.TestCase):
    def check(self, chars, b, w):
        sides, _ = interpret(chars)
        for side, want in ((sides["b"], b), (sides["w"], w)):
            self.assertEqual(side.hand if side.status == "read" else side.status, want, side)

    def test_vertical_pair(self):
        chars = column("▲先手 角歩十八", 10, 0.3) + column("△後手 なし", -1, 8.7, True)
        self.check(chars, dict(角=1, 歩=18), {})

    def test_view_from_gote(self):
        chars = column("△後手 角歩二", 10, 0.3) + column("▲先手 なし", -1, 8.7, True)
        self.check(chars, {}, dict(角=1, 歩=2))

    def test_orientation(self):
        turned = row("先手持駒 歩", 0.3, -1.5) + row("後手持駒 なし", 0.3, 9.7)
        self.assertTrue(interpret(turned)[1])
        self.check(turned, dict(歩=1), {})
        self.assertFalse(interpret(row("後手持駒 歩", 0.3, -1.5) + row("先手持駒 なし", 0.3, 9.7))[1])
        self.assertFalse(interpret(row("先手持駒 歩", 0.3, 9.7) + row("後手持駒 なし", 0.3, 10.6))[1])
        self.assertTrue(interpret(column("△後手 角", 10, 0.3) + column("▲先手 なし", -1, 8.7, True))[1])

    def test_stacked_below(self):
        self.check(row("攻方持駒 歩3", 0.3, 9.7) + row("受方持駒 香歩12", 0.3, 10.6), dict(歩=3), dict(香=1, 歩=12))

    def test_repeated_and_tsu(self):
        self.check(row("先手持駒 歩歩歩", 0.3, 9.7) + row("後手方 歩一つ", 0.3, 10.6), dict(歩=3), dict(歩=1))

    def test_right_to_left(self):
        self.check(row("持駒 金歩", 8, 9.7, step=-1), dict(金=1, 歩=1), "absent")

    def test_unlabelled_above_is_far_side(self):
        self.check(row("持駒 金歩", 0.3, -1.5) + row("持駒 なし", 0.3, 9.7), {}, dict(金=1, 歩=1))

    def test_rest(self):
        self.check(column("△持駒 残りすべて", -1, 8, True) + column("▲持駒 金", 10, 5), dict(金=1), "rest")

    def test_caption_is_not_a_hand(self):
        self.check(row("図は▲6八飛まで", 1, -1.5) + row("▲7六歩", 1, 10), "absent", "absent")

    def test_unknown_character_holds(self):
        self.check(row("持駒 ?", 0.3, 9.7), "hold", "absent")
        self.check(row("持駒 歩?", 0.3, 9.7), "hold", "absent")

    def test_weak_character_holds(self):
        chars = row("持駒 歩二", 0.3, 9.7)
        chars[-1].p = 0.5
        self.check(chars, "hold", "absent")

    def test_missed_character_holds(self):
        chars = row("持駒 角銀桂", 0.3, 9.7)
        del chars[-2]
        chars[-1].x += 0.2
        self.check(chars, "hold", "absent")

    def test_row_touching_the_board(self):
        self.check(row("持駒 角銀桂", 0.3, 9.4), dict(角=1, 銀=1, 桂=1), "absent")

    def test_counts_beside_pieces(self):
        chars = column("▲飛金桂", 10, 1.5, size=1) + [Char(10.8, 3.5, 0.6, "3", 0.99, False, 1)]
        self.check(chars, dict(飛=1, 金=3, 桂=1), "absent")
        chars = column("△歩", -0.6, 7.5, True, 1) + [Char(-1.4, 6.5, 0.6, "5", 0.99, True, 1)]
        self.check(chars, "absent", dict(歩=5))

    def test_two_digits_beside_rotated_piece(self):
        chars = column("△歩", -0.6, 7.5, True, 1)
        chars += [Char(-1.3, 6.5, 0.6, "1", 0.99, True, 1), Char(-1.65, 6.5, 0.6, "2", 0.99, True, 1)]
        self.check(chars, "absent", dict(歩=12))

    def test_excess_holds(self):
        sides, _ = interpret(row("持駒 歩22", 0.3, 9.7))
        audit(sides, {})
        self.assertEqual(sides["b"].status, "hold")

    def short_pawns(self, black, white):
        sides, _ = interpret(row(black, 0.3, 9.7, 0.4) + row(white, 0.3, 10.6))
        kings = [Char(4.5, 0.5, 0.8, "玉", 1, True, 1), Char(4.5, 8.5, 0.8, "玉", 1, False, 1)]
        audit(sides, pieces_on(kings))
        return sides["b"].status

    def test_missed_count_holds(self):
        self.assertEqual(self.short_pawns("先手持駒 飛二角二金四銀四桂四", "後手持駒 香四歩"), "hold")
        self.assertEqual(self.short_pawns("先手持駒 飛二角二金四銀四桂四", "後手持駒 香四歩十八"), "read")

    def test_handicap_and_problems_may_lack_pieces(self):
        self.assertEqual(self.short_pawns("下手持駒 金四銀四", "上手持駒 歩十八"), "read")
        self.assertEqual(self.short_pawns("下手持駒 金四銀四", "上手持駒 歩"), "hold")
        self.assertEqual(self.short_pawns("攻方持駒 金", "受方持駒 なし"), "read")

    def test_unclear_square_is_not_counted(self):
        sides, _ = interpret(row("持駒 飛二", 0.3, 9.7))
        audit(sides, {(0, 0): ("飛", True, 0.6)})
        self.assertEqual(sides["b"].status, "read")
        audit(sides, {(0, 0): ("飛", True, 0.99)})
        self.assertEqual(sides["b"].status, "hold")

    def test_rest_with_a_missed_character(self):
        self.check(column("△持駒 残りすて", -1, 8, True) + column("▲持駒 金", 10, 5), dict(金=1), "rest")
        self.check(column("△持駒 残すて", -1, 8, True) + column("▲持駒 金", 10, 5), dict(金=1), "rest")

    def test_problem_title_is_not_a_hand(self):
        self.check(row("??持5手", 0.3, -1.5) + row("持駒 金", 0.3, 9.7), dict(金=1), "absent")

    def test_misread_label_still_holds(self):
        self.check(row("持持なし", 0.3, 9.7), "hold", "absent")

    def test_count_words_and_separators(self):
        self.check(row("先手持駒 歩×12、金2枚", 0.3, 9.7) + row("後手持駒 桂二枚", 0.3, 10.6), dict(歩=12, 金=2), dict(桂=2))

    def test_player_name(self):
        chars = column("▲???", 10, 0.3) + column("角歩二", 10, 3.3)
        self.check(chars, dict(角=1, 歩=2), "absent")
        # Without a gap the unknown characters may be pieces.
        self.check(column("▲??歩", 10, 0.3), "hold", "absent")
        self.check(row("▲同?歩", 0.3, -1.5), "absent", "absent")

    def test_stand_below_the_board(self):
        near = row("飛", 0.4, 10, 0.9) + row("歩", 2.0, 10, 0.9) + [Char(2.7, 10.1, 0.5, "4", 0.99, False, 1)]
        far = row("角", 8.6, -1.2, 0.9, rot=True)
        self.check(near + far, dict(飛=1, 歩=4), dict(角=1))

    def test_stand_in_two_columns(self):
        self.check(column("飛金", 10, 1, size=0.9) + column("銀歩", 11.2, 1, size=0.9), dict(飛=1, 金=1, 銀=1, 歩=1), "absent")

    def test_full_set(self):
        chars = row("先手持駒 飛二角二金四銀四桂四", 0.3, 9.7, 0.4) + row("後手持駒 香四歩十八", 0.3, 10.6)
        sides, _ = interpret(chars)
        self.assertFalse(any(audit(sides, pieces_on([Char(4.5, 0.5, 0.8, "玉", 1, True, 1)])).values()))

    def numbers(self, flip=False):
        files = [Char(i + 0.5, -0.4, 0.3, f"c{i + 1 if flip else 9 - i}", 0.99, False, 1) for i in range(9)]
        return files + [Char(9.3, i + 0.5, 0.3, f"c{9 - i if flip else i + 1}", 0.99, False, 1) for i in range(9)]

    def opening(self, without=""):
        """The first position, minus some pieces of the far side."""
        chars = []
        for y, line in enumerate(("香桂銀金玉金銀桂香", " 角     飛 ", "歩" * 9)):
            for x, k in enumerate(line):
                chars += [Char(8.5 - x, 8.5 - y, 0.8, k, 0.99, False, 1), Char(x + 0.5, y + 0.5, 0.8, k, 0.99, True, 1)] if k != " " else []
        for k in without:
            chars.remove(next(c for c in chars if c.rot and c.name == k))
        return chars

    def settled(self, chars, numbers=True):
        chars = chars + self.numbers() if numbers and not any(c.name[0] == "c" for c in chars) else chars
        sides, flip = interpret(chars)
        audit(sides, pieces_on(chars))
        return [s.hand if s.status == "read" else s.status for s in (sides["b"], sides["w"])], flip

    def test_numbers_show_the_direction(self):
        stand = [Char(9.9, 7, 0.8, "角", 0.99, False, 1), Char(-0.9, 2, 0.8, "飛", 0.99, True, 1)]
        board = [c for c in self.opening("角飛")]
        self.assertEqual(self.settled(board + stand + self.numbers()), ([dict(角=1), dict(飛=1)], False))
        self.assertEqual(self.settled(board + stand + self.numbers(True)), ([dict(飛=1), dict(角=1)], True))
        unread = self.numbers()
        for c in unread:
            c.name = "c5"
        self.assertEqual(self.settled(board + stand + unread)[0], ["hold", "hold"])

    def rest(self, pawns, *, gone=()):
        """A lone king, with the pieces left over listed for the defender."""
        listed = [(k, n) for k, n in dict(飛=2, 角=2, 金=4, 銀=4, 桂=4, 香=4).items() if k not in gone]
        chars = [Char(4.5, 0.5, 0.8, "玉", 0.99, True, 1)] + self.numbers()
        chars += row("△持駒 " + "".join(f"{k}{n}" for k, n in listed) + pawns, 0.3, -1.5, 0.45)
        return self.settled(chars + row("▲持駒 なし", 0.3, 9.7))[0][1]

    def test_missed_digit_of_the_pawns(self):
        everything = dict(飛=2, 角=2, 金=4, 銀=4, 桂=4, 香=4, 歩=18)
        self.assertEqual(self.rest("歩18"), everything)
        self.assertEqual(self.rest("歩1"), everything)
        self.assertEqual(self.rest("歩8"), everything)
        self.assertEqual(self.rest("歩3"), "hold")
        # With another kind missing, the pawns may be meant as written.
        self.assertEqual(self.rest("歩1", gone="飛")["歩"], 1)

    def test_lone_label_at_the_turned_end(self):
        # The numbers run from the left, so the unlabelled far hand is sente's.
        chars = self.numbers(True) + column("△なし", 10, 5) + column("角銀歩二", -1, 8.7, True)
        sides, flip = interpret(chars)
        self.assertTrue(flip)
        self.assertEqual((sides["b"].hand, sides["w"].hand), (dict(角=1, 銀=1, 歩=2), {}))

    def test_direction_is_not_guessed(self):
        stand = [Char(9.9, 7, 0.8, "角", 0.99, False, 1)]
        self.assertEqual(self.settled(self.opening("角") + stand, False)[0], ["hold", "hold"])

    def test_total_shows_an_empty_hand(self):
        stand = [Char(9.9, 7, 0.8, "角", 0.99, False, 1)]
        self.assertEqual(self.settled(self.opening("角") + stand)[0], [dict(角=1), {}])
        self.assertEqual(self.settled(self.opening("角飛") + stand)[0][0], "hold")

    def test_total_settles_doubtful_characters(self):
        stand = [Char(9.9, 7, 0.8, "角", 0.7, False, 1), Char(9.9, 8.5, 0.8, "金", 0.5, False, 1)]
        self.assertEqual(self.settled(self.opening("角") + stand)[0], [dict(角=1), {}])

    def test_handicap_totals(self):
        self.assertEqual(self.settled(self.opening("飛角桂桂香香"))[0], [{}, {}])
        self.assertEqual(self.settled(self.opening("飛"))[0], ["absent", "absent"])

    def test_column_past_the_corner(self):
        self.check(column("△持駒 金歩五", -1, 3.2, True), "absent", dict(金=1, 歩=5))

    def test_total_counts_a_pile(self):
        pile = [Char(9.6 + 0.3 * i, 8.5, 0.8, "歩", 0.99, False, 1) for i in range(3)]
        self.assertEqual(self.settled(self.opening("歩歩歩歩歩") + pile)[0], [dict(歩=5), {}])
        self.assertEqual(self.settled(self.opening("歩歩歩歩歩金") + pile)[0][0], "hold")

    def test_lone_zero_is_a_doubtful_ten(self):
        stand = [Char(9.9, 7, 0.8, "歩", 0.99, False, 1), Char(10.6, 7.1, 0.4, "0", 0.99, False, 1)]
        self.assertEqual(self.settled(self.opening("歩" * 9) + [Char(9.9, 5, 0.8, "角", 0.99, False, 1)] + stand)[0][0], "hold")
        chars = [c for c in self.opening("歩" * 9) if not (c.name == "歩" and c.x < 1)]
        self.assertEqual(self.settled(chars + [Char(9.9, 7, 0.8, "歩", 0.99, False, 1), Char(10.6, 7.1, 0.4, "0", 0.99, False, 1)])[0], [dict(歩=10), {}])

    def test_clock_is_not_a_count(self):
        clock = [Char(10.4 + i * 0.2, 7.1, 0.35, k, 0.99, False, 1) for i, k in enumerate("0:21")]
        self.assertEqual(self.settled(self.opening("角") + [Char(9.8, 7, 0.8, "角", 0.99, False, 1)] + clock)[0], [dict(角=1), {}])

    def test_counts_between_pieces_in_a_row(self):
        chars = [Char(1 + 2 * i, 10, 0.8, k, 0.99, False, 1) for i, k in enumerate("金銀歩")]
        chars += [Char(1.7, 10, 0.5, "2", 0.99, False, 1), Char(5.7, 10, 0.5, "3", 0.99, False, 1)]
        self.check(chars, dict(金=2, 銀=1, 歩=3), "absent")

    def test_wide_gaps_do_not_split_a_stand(self):
        stand = [Char(10, y, 0.8, k, 0.99, False, 1) for y, k in ((4.6, "飛"), (6, "銀"), (8.5, "歩"))]
        self.assertEqual(self.settled(self.opening("飛銀歩") + stand)[0], [dict(飛=1, 銀=1, 歩=1), {}])

    def test_count_below_a_piece(self):
        stand = [Char(9.9, 5, 0.8, "角", 0.99, False, 1), Char(9.9, 7, 0.8, "歩", 0.99, False, 1), Char(9.9, 7.65, 0.4, "3", 0.99, False, 1)]
        self.assertEqual(self.settled(self.opening("角歩歩歩") + stand)[0], [dict(角=1, 歩=3), {}])

    def test_both_hands_in_one_column(self):
        chars = column("△角", 10, 0.5) + column("▲金歩", 10, 6.5)
        self.assertEqual(self.settled(self.opening("角金歩") + chars)[0], [dict(金=1, 歩=1), dict(角=1)])

    def test_mark_read_upside_down_belongs_to_its_column(self):
        far = column("△??? 金香", -0.7, 3.6, True)
        mark = [Char(-0.7, 5.1, 0.7, "▲", 0.99, True, 1)]
        near = [Char(-0.7, y, 0.7, k, 0.99, r, 1) for y, k, r in ((5.8, "other", True), (6.5, "other", True), (7.7, "桂", False), (8.3, "三", False), (8.9, "歩", False))]
        self.check(far + mark + near, dict(桂=3, 歩=1), dict(金=1, 香=1))

    def test_faint_mark_does_not_name_the_owner(self):
        stand = column("飛銀", 10, 5.4, size=0.9)
        self.check(stand + [Char(10, 4.6, 0.6, "△", 0.22, False, 1)], dict(飛=1, 銀=1), "absent")

    def test_headings(self):
        self.check(row("持 角", 5.5, 9.5), dict(角=1), "absent")
        self.check(row("持 なし", 5.5, 9.5), {}, "absent")
        self.check(row("持ち駒二金金銀", 0.4, 9.7), dict(金=2, 銀=1), "absent")
        self.check(column("持ち駒1角桂", 10.7, 1.3), dict(角=1, 桂=1), "absent")
        self.check([Char(10.7, -0.5, 1.5, "5", 0.97, False, 1)] + column("持ち駒:角桂", 10.7, 1.3), dict(角=1, 桂=1), "absent")
        self.check(column("上手な", -1.1, 1.6, True), "absent", {})

    def test_number_away_from_the_coordinates(self):
        chars = column("持駒角桂", 9.5, 0.8, size=0.9) + [Char(10.4, 3.5, 0.7, "c2", 0.97, False, 1)]
        self.check(chars, dict(角=1, 桂=2), "absent")

    def test_part_of_a_board(self):
        kings = [Char(4.5, 0.5, 0.8, "玉", 0.99, True, 1), Char(4.5, 8.5, 0.8, "玉", 0.99, False, 1)]
        for hand, want in (("角歩二", dict(角=1, 歩=2)), ("角歩2", "hold")):
            chars = kings + column("▲先手 " + hand, 10, 0.3) + column("△後手 なし", -1, 8.7, True)
            self.assertEqual(self.settled(chars)[0][0], want)

    def test_lone_king_shows_the_direction(self):
        king = Char(4.5, 0.5, 0.8, "玉", 0.99, True, 1)
        stand = [Char(9.6, 8.5, 0.8, "香", 0.99, False, 1)]
        self.assertEqual(self.settled([king] + stand, False)[0], [dict(香=1), "absent"])
        self.assertEqual(self.settled([king, Char(4.5, 8.5, 0.8, "玉", 0.99, False, 1)] + stand, False)[0][0], "hold")

    def test_short_name_before_one_piece(self):
        chars = [Char(10.3, y, 0.62, k, 0.99, False, 1) for y, k in ((0.3, "▲"), (0.95, "other"), (1.6, "other"), (2.5, "歩"))]
        self.check(chars, dict(歩=1), "absent")

    def test_handicap_named_without_its_name(self):
        chars = self.opening("香歩") + column("▲先手 歩", 10, 0.3) + column("△後手 なし", -1, 8.7, True)
        self.assertEqual(self.settled(chars)[0], [dict(歩=1), {}])
        self.assertEqual(self.settled(self.opening("歩歩") + column("▲先手 歩", 10, 0.3) + column("△後手 なし", -1, 8.7, True))[0][0], "hold")

    def test_none_written_across_a_column(self):
        black = [Char(10.4, 0.6, 0.71, "▲", 1, False, 1), Char(10.3, 1.5, 0.74, "な", 1, False, 1)]
        white = [Char(-1.0, 7.7, 0.67, "し", 0.99, True, 1), Char(-0.6, 7.7, 0.74, "other", 0.57, True, 1), Char(-0.6, 8.5, 0.66, "△", 1, True, 1)]
        self.check(black + white, {}, {})
        white[0].p, white[1].name = 0.6, "other"
        self.check(black + white, {}, "absent")

    def test_none_with_a_doubtful_character(self):
        self.check(row("後手持駒し", 0.4, 9.7), "absent", {})
        chars = row("△手持駒なし", 0.4, 9.7)
        chars[1].p = 0.58
        self.check(chars, "absent", {})
        chars[1].p, chars[4].p = 0.99, 0.58
        self.check(chars, "absent", "hold")

    def test_hand_in_two_rows(self):
        first = row("持駒 金歩歩", 0.7, 10.4)
        self.check(first + row("歩歩", 2.5, 11.4), dict(金=1, 歩=4), "absent")
        self.check(first + row("歩歩", 5.5, 11.4), dict(金=1, 歩=2), "absent")
        upper = [Char(8.3 - 0.6 * i, -1.5, 0.6, c, 0.99, True, 1) for i, c in enumerate("持駒 金歩") if c != " "]
        self.check(upper + [Char(6.5, -2.5, 0.6, "歩", 0.99, True, 1)], "absent", dict(金=1, 歩=2))

    def test_row_past_the_corner_of_the_board(self):
        self.check(row("持ち駒:歩4、香", 7.4, 9.3, 0.26), dict(歩=4, 香=1), "absent")
        self.check(row("持ち駒:歩4、", 7.4, 9.3, 0.26), "hold", "absent")

    def test_two_upright_columns(self):
        self.check(column("持駒 歩歩", 10.2, 2.2) + column("持駒 角歩", -0.5, 2.2), dict(歩=2), dict(角=1, 歩=1))

    def test_name_that_ends_in_a_piece(self):
        hand = [Char(8.3 - 0.6 * i, -2.5, 0.6, c, 0.99, True, 1) for i, c in enumerate("持駒 金") if c != " "]
        name = [Char(x, -1.5, 0.55, c, 0.99, True, 1) for x, c in ((8.5, "△"), (7.4, "other"), (6.8, "other"), (5.7, "歩"))]
        self.check(hand + name, "absent", dict(金=1))
        self.check(name, "absent", dict(歩=1))

    def test_closer_look(self):
        king = Char(4.5, 0.5, 0.8, "玉", 0.99, True, 1)
        merged = [king, Char(9.5, 8.4, 1.05, "角", 0.99, False, 1)]
        pair = [Char(9.5, y, 0.6, "角", 0.99, False, 1) for y in (8.0, 8.6)]
        self.assertEqual(decide(merged, None, None, lambda: pair)[0]["b"].status, "hold")
        small = row("持駒 なし", 0.3, 9.7, 0.4)
        broken = [king] + [c for c in small if c.name != "な"]
        self.assertEqual(decide(broken, None, None, lambda: small)[0]["b"].status, "read")
        self.assertEqual(decide([king], None, None, lambda: small)[0]["b"].status, "read")


class Boards(unittest.TestCase):
    def draw(self, pale=False, touching=False):
        image = np.full((260, 260, 3), 255, np.uint8)
        for i in range(10):
            image[40 + 21 * i, 30:220] = image[40:230, 30 + 21 * i] = 0
        if touching:
            for i in range(9):
                image[50 + 21 * i, 219:233] = 0
        if pale:
            lines = np.zeros((260, 260), bool)
            lines[19::21] = lines[:, 9::21] = True
            image[lines & (image[..., 0] > 0)] = 225
        return image

    def test_cut_board(self):
        image = np.full((200, 200, 3), 255, np.uint8)
        # Six files and six ranks from the upper right corner, cut at the left and below.
        for i in range(7):
            image[20 + 24 * i, 20:173] = image[20:173, 28 + 24 * i] = 0
        image[90:100, 4:12] = 0
        boards = find_boards(image)
        np.testing.assert_allclose(boards[0][1], [(-44, 20), (172, 20), (172, 236), (-44, 236)], atol=2)
        whole, corners = completed(image, boards[0][1])
        np.testing.assert_allclose(corners - corners[0], [(0, 0), (216, 0), (216, 216), (0, 216)], atol=2)
        # What stood beside the cut now stands beside the completed board.
        self.assertTrue((whole[90:100, 4:12] == 0).all())
        self.assertGreater(corners[0][0], 12)
        same, _ = completed(self.draw(), find_boards(self.draw())[0][1])
        self.assertEqual(same.shape, (260, 260, 3))

    def test_print_and_grids_that_touch_the_board(self):
        for options in ({}, dict(pale=True), dict(touching=True)):
            boards = find_boards(self.draw(**options))
            self.assertTrue(boards, options)
            np.testing.assert_allclose(boards[0][1], [(30, 40), (219, 40), (219, 229), (30, 229)], atol=2)


if __name__ == "__main__":
    unittest.main()
