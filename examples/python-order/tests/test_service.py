from orders.service import submit


def test_submit():
    assert submit(12, 2).amount == 24
