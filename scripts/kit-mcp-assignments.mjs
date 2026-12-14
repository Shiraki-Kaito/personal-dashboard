import {
  kitCourseReference,
  diagnoseKitAssignmentIdentity,
} from "./kit-identity.mjs";
import { kitInstant } from "../src/kit-schema.js";

export function kitTableComplete(info, count, filter, length) {
  if (info.trim() === "全0件中 0件を表示")
    return count === 0 && filter === "" && length === "-1";
  const match = /^全(\d+)件中\s*(\d+)～(\d+)件を表示$/.exec(info.trim());
  return (
    !!match &&
    filter === "" &&
    length === "-1" &&
    Number(match[1]) === count &&
    Number(match[3]) === count &&
    Number(match[2]) === (count ? 1 : 0)
  );
}
export function kitDisplayDate(value) {
  const m = /^(20\d{2})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
  const iso = m
    ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+09:00`
    : null;
  return kitInstant(iso) ? iso : null;
}

export async function searchKitAssignments(list) {
  const previous = await list.locator("#DTDashboardMyList").elementHandle();
  try {
    const [response] = await Promise.all([
      list.waitForResponse(
        (response) => {
          const url = new URL(response.url());
          return (
            url.origin === "https://mars41.mars.kanazawa-it.ac.jp" &&
            /\/DashboardMyList(?:Search)?$/.test(url.pathname)
          );
        },
        { timeout: 30000 },
      ),
      list.getByRole("button", { name: "検索", exact: true }).click(),
    ]);
    if (!response.ok()) throw Error("課題検索が失敗しました");
    await previous.waitForElementState("hidden", { timeout: 30000 });
    await list.waitForSelector("#DTDashboardMyList", { timeout: 30000 });
  } finally {
    await previous?.dispose();
  }
}

// 取得境界を注入し、照会は必ず1授業ずつ終了してから次へ進む。
export async function enrichKitAssignments(snapshot, readCourse) {
  const complete = kitTableComplete(
    snapshot.info,
    snapshot.rows.length,
    snapshot.filter,
    snapshot.length,
  );
  const assignments = snapshot.rows.map((row) => ({
    ...row,
    identity: null,
    identityReason: "invalid-course",
  }));
  let failedCourses = 0;
  for (const action of new Set(snapshot.rows.map((row) => row.courseAction))) {
    if (!kitCourseReference(action)) continue;
    let links;
    try {
      links = await readCourse(action);
    } catch {
      failedCourses++;
      for (const row of assignments.filter(
        (row) => row.courseAction === action,
      ))
        row.identityReason = "course-fetch-failed";
      continue;
    }
    for (const row of assignments.filter(
      (row) => row.courseAction === action,
    )) {
      const diagnosis = diagnoseKitAssignmentIdentity(
        row,
        snapshot.rows,
        links,
      );
      row.identity = diagnosis.identity;
      row.identityReason = diagnosis.reason;
    }
  }
  // 2行が同一IDへ解決された場合はどちらも登録しない。
  const counts = new Map();
  for (const row of assignments)
    if (row.identity) {
      const key = JSON.stringify(row.identity);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  for (const row of assignments)
    if (row.identity && counts.get(JSON.stringify(row.identity)) > 1) {
      row.identity = null;
      row.identityReason = "duplicate-id";
    }
  return {
    identityProfile: "native-v1",
    complete: complete && failedCourses === 0,
    failedCourses,
    count: assignments.length,
    assignments: assignments.map(({ courseAction, ...row }) => row),
  };
}

export async function fetchAssignmentsWithIdentity(
  session,
  portalNavi,
  query,
  audit = null,
) {
  let stage = "portal";
  try {
    return await session.withPage(portalNavi, async (page) => {
      stage = "open-list";
      await session.pace();
      const [list] = await Promise.all([
        page.context().waitForEvent("page", { timeout: 30000 }),
        page.locator(".kadaijoukyouBtn").first().click(),
      ]);
      try {
        stage = "list-ready";
        await list.waitForSelector("#DTDashboardMyList", { timeout: 30000 });
        if (query.types) {
          const labels = [
            "ポートフォリオ",
            "レポート課題",
            "クイズ小テスト",
            "アンケート",
            "プロジェクトデザインチーム課題",
            "プロジェクトデザイン個人課題",
            "自己点検",
          ];
          if (
            !Array.isArray(query.types) ||
            !query.types.length ||
            query.types.some((t) => !labels.includes(t))
          )
            throw Error("Unsupported type filter");
          for (const [index, label] of labels.entries()) {
            const input = list.locator(`input[name="REPORT_KIND${index + 1}"]`);
            const actual = await input.evaluate((e) =>
              [...(e.labels || [])].map((l) => l.textContent.trim()).join(" "),
            );
            if (actual !== label) throw Error("Type filter changed");
            await input.setChecked(query.types.includes(label));
          }
        }
        if (query.from || query.to || query.types) {
          if (query.from)
            await list.locator("#TARGET_START_DATE").fill(query.from);
          if (query.to) await list.locator("#TARGET_END_DATE").fill(query.to);
          await session.pace();
          stage = "search";
          await searchKitAssignments(list);
        }
        stage = "snapshot";
        await list
          .locator('select[name="DTDashboardMyList_length"]')
          .selectOption("-1");
        const snapshot = await list.evaluate(() => ({
          info:
            document.querySelector("#DTDashboardMyList_info")?.textContent ||
            "",
          filter:
            document.querySelector("#DTDashboardMyList_filter input")?.value ??
            "missing",
          length: document.querySelector(
            'select[name="DTDashboardMyList_length"]',
          )?.value,
          rows: [...document.querySelectorAll("#DTDashboardMyList tbody tr")]
            .filter((r) => !r.querySelector(".dataTables_empty"))
            .map((r) => ({
              cells: [...r.querySelectorAll("td")]
                .slice(0, 6)
                .map((td) => td.textContent.replace(/\s+/g, " ").trim()),
              courseAction:
                r.querySelector("button")?.getAttribute("onclick") || "",
            })),
        }));
        if (snapshot.rows.length > 200) {
          const error = Error("課題件数が範囲上限を超えました");
          error.code = "KIT_RANGE_LIMIT";
          throw error;
        }
        if (snapshot.rows.some((row) => row.cells.length !== 6))
          throw Error("課題一覧の形式または上限を確認してください");
        const rawSnapshot = structuredClone(snapshot);
        const sourceLinks = [];
        snapshot.rows = snapshot.rows.map(({ cells, courseAction }) => ({
          course: cells[0],
          type: cells[1],
          title: cells[2],
          startsAt: kitDisplayDate(cells[3]),
          deadline: kitDisplayDate(cells[4]),
          status: cells[5],
          submitted: /^(提出済|提出済み|Submitted)$/i.test(cells[5]),
          courseAction,
        }));
        const result = await enrichKitAssignments(snapshot, async (action) => {
          stage = "course";
          await session.pace();
          const button = list
            .locator("#DTDashboardMyList button")
            .filter({ hasText: "照会" });
          const buttons = await button.all();
          let target;
          for (const candidate of buttons)
            if ((await candidate.getAttribute("onclick")) === action) {
              target = candidate;
              break;
            }
          if (!target) throw Error("授業照会先を確認できません");
          const [course] = await Promise.all([
            list.context().waitForEvent("page", { timeout: 30000 }),
            target.click(),
          ]);
          try {
            await course.waitForSelector("#homework", { timeout: 30000 });
            const links = await course
              .locator("a[href]")
              .evaluateAll((elements) =>
                elements
                  .filter((e) => e.textContent.trim().startsWith("【"))
                  .map((e) => ({
                    text: e.textContent.replace(/\s+/g, " ").trim(),
                    href: e.getAttribute("href"),
                  })),
              );
            sourceLinks.push({ action, links });
            return links;
          } finally {
            await course.close();
          }
        });
        if (audit) await audit(rawSnapshot, sourceLinks, result);
        return result;
      } finally {
        await list.close();
      }
    });
  } catch (error) {
    error.kitStage = stage;
    throw error;
  }
}
