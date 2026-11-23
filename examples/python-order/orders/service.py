from .pricing import total as calculate_total


class Order:
    def __init__(self, amount: int):
        self.amount = amount


def submit(unit_price: int, quantity: int) -> Order:
    return Order(calculate_total(unit_price, quantity))
