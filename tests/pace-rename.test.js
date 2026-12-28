import assert from "node:assert/strict";
import test from "node:test";
import { cookieClient, startTestApp } from "./helpers.js";

function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function findCat(spending, id) {
  return Object.values(spending.groups).flat().find((c) => c.id === id);
}

test("spending pace: at/under budget is never 'over'; strictly over budget is 'over'; budget edits flip status; rename shows in spending", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    await client.request("/api/auth/signup", { method: "POST", body: { email: "pace@example.com", password: "password1" } });
    const cats = (await client.request("/api/categories")).data.categories.filter((c) => c.kind === "expense");
    const mortgage = cats[0];
    const water = cats[1];
    const over = cats[2];
    const edited = cats[3];
    const zero = cats[4];
    const setBudget = (c, v) => client.request(`/api/categories/${c.id}`, { method: "PATCH", body: { monthly_budget: v } });
    await setBudget(mortgage, 826);
    await setBudget(water, 90);
    await setBudget(over, 826);
    await setBudget(edited, 787);
    await setBudget(zero, 0);

    const today = iso(new Date());
    const rows = [
      [mortgage, 826],
      [water, 83],
      [over, 827],
      [edited, 826],
      [zero, 50],
    ];
    const csv = "Date,Description,Amount\n" + rows.map(([c, amt], i) => `${today},PACE TEST ${i},${amt.toFixed(2)}`).join("\n") + "\n";
    await client.request("/api/import/csv", { method: "POST", body: { csv, mapping: { date: 0, description: 1, amount: 2 }, positiveIsExpense: true } });
    const txs = (await client.request("/api/transactions")).data.transactions;
    for (let i = 0; i < rows.length; i += 1) {
      const tx = txs.find((t) => t.name === `PACE TEST ${i}`);
      await client.request(`/api/transactions/${tx.id}/category`, { method: "POST", body: { category_id: rows[i][0].id, remember: false } });
    }

    for (const period of ["month", "ytd"]) {
      const sp = (await client.request(`/api/spending?period=${period}`)).data;
      const m = findCat(sp, mortgage.id);
      assert.equal(m.spent, 826);
      if (period === "month") {
        assert.notEqual(m.pace, "over", "$826 of $826 must not be over");
        assert.equal(m.pace, "on_budget");
        const w = findCat(sp, water.id);
        assert.equal(w.spent, 83);
        assert.equal(w.pace, "on_pace", "$83 of $90 is on pace");
        const o = findCat(sp, over.id);
        assert.equal(o.spent, 827);
        assert.equal(o.pace, "over", "$827 of $826 is over budget");
        const e = findCat(sp, edited.id);
        assert.equal(e.pace, "over", "$826 of $787 is over budget");
        assert.notEqual(findCat(sp, zero.id).pace, "over", "$0 budget stays calm");
      }
    }

    // Raising the budget from $787 to $826 flips the status out of 'over' immediately.
    await setBudget(edited, 826);
    const after = (await client.request("/api/spending?period=month")).data;
    const e2 = findCat(after, edited.id);
    assert.equal(e2.budget, 826);
    assert.notEqual(e2.pace, "over");
    assert.equal(e2.pace, "on_budget");

    // Rename shows up in /api/spending and /api/categories.
    const renamed = await client.request(`/api/categories/${water.id}`, { method: "PATCH", body: { name: "Water & Sewer" } });
    assert.equal(renamed.status, 200);
    const sp2 = (await client.request("/api/spending?period=month")).data;
    assert.equal(findCat(sp2, water.id).name, "Water & Sewer");
    assert.equal(findCat(sp2, water.id).monthly_budget, 90, "rename keeps budget");
    const catsAfter = (await client.request("/api/categories")).data.categories;
    assert.equal(catsAfter.find((c) => c.id === water.id).name, "Water & Sewer");

    // Other users cannot rename.
    const b = cookieClient(app.base);
    await b.request("/api/auth/signup", { method: "POST", body: { email: "pace-b@example.com", password: "password1" } });
    const stolen = await b.request(`/api/categories/${water.id}`, { method: "PATCH", body: { name: "Hacked" } });
    assert.equal(stolen.status, 404);
  } finally {
    await app.close();
  }
});
