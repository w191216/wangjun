from app.crew_synthesis import CrewCatalog

CAT = CrewCatalog()


def test_catalog_loaded():
    assert len(CAT.designs) > 500
    assert len(CAT.recipes) > 10000
    assert 434 in CAT.producible


def test_simple_recipe():
    # 7 (Green Ranger - Oliver) + 10 (Mr Coconut) -> 434
    cat = CrewCatalog()
    rec = next(r for r in cat.recipes if r.to == 434 and {r.a, r.b} == {7, 10})
    target = rec.to
    res = CAT.solve(
        [{"design_id": rec.a, "count": 1}, {"design_id": rec.b, "count": 1}],
        target,
        1,
    )
    assert res.feasible
    assert len(res.steps) == 1
    assert (res.steps[0].a, res.steps[0].b, res.steps[0].to) == (rec.a, rec.b, target)


def test_insufficient_inventory():
    res = CAT.solve([{"design_id": 7, "count": 1}], 434, 1)
    assert not res.feasible
    assert "库存不足" in res.reason


def test_non_producible_crew():
    res = CAT.solve([], 1, 1)  # Laura, Special
    assert not res.feasible
    assert "不能通过合成获得" in res.reason


def test_same_design_recipe_consumes_two():
    # 10 + 10 -> 115
    res = CAT.solve([{"design_id": 10, "count": 2}], 115, 1)
    assert res.feasible
    assert len(res.steps) == 1
    assert res.steps[0].a == res.steps[0].b == 10


def test_reserved_crew_not_consumed():
    rec = next(r for r in CAT.recipes if r.to == 434 and {r.a, r.b} == {7, 10})
    res = CAT.solve(
        [
            {"design_id": rec.a, "count": 1, "reserved": 1},
            {"design_id": rec.b, "count": 1},
        ],
        rec.to,
        1,
    )
    assert not res.feasible


def test_multi_tier_chain():
    epics = [d["id"] for d in CAT.designs.values() if d["rarity"] == "Epic"]
    res = CAT.solve([{"design_id": e, "count": 2} for e in epics], 384, 1, time_limit_s=20)
    assert res.feasible
    assert len(res.steps) == 3
    # 步骤按档位从低到高
    tiers = [CAT.designs[s.to]["tier"] for s in res.steps]
    assert tiers == sorted(tiers)


def test_keeps_one_of_each_when_possible():
    # 给足重复的 Hero，求解不应耗光任何原有种类
    heroes = [d["id"] for d in CAT.designs.values() if d["rarity"] == "Hero"]
    targets = sorted({r.to for r in CAT.recipes if r.tier == 5})
    inv = [{"design_id": h, "count": 4} for h in heroes]
    res = CAT.solve(inv, targets[0], 1, time_limit_s=20)
    assert res.feasible
    assert res.lost_designs == []
