# Traces to SPEC.md §7.1 (Tool registry — structured tools), §8 (Phase 2 — structured tables / DBs).
# Phase 2 adds structured tools (`create_table`, `add_row`, `add_column`, `update_cell`) that compose into
# the existing `apply_edits` transactional path (SPEC §7.2). The table lives inside `Page.content` JSON as a
# block, so no Prisma schema change is required.

@phase2 @agent
Feature: Structured tables (Phase 2)
  As the agent orchestrator
  I want ID-anchored, discover-before-edit table operations applied transactionally
  So that agents can build structured tables on a page without ever leaving the editing contract

  Background:
    Given an onboarded workspace with a connected model
    And a page "Finance" populated with a heading and a paragraph

  # --- Tool catalogue (SPEC §7.1) -------------------------------------------

  Scenario: The structured-table tools are in the agent tool catalogue
    When the operator lists available tools via GET /agents/tools
    Then the catalogue includes "create_table"
    And the catalogue includes "add_row"
    And the catalogue includes "add_column"
    And the catalogue includes "update_cell"

  Scenario: A least-privilege profile may opt in to structured-table tools
    Given a profile "Budget" with allowedTools ["read_block", "apply_edits", "create_table", "add_row"]
    When the agent turns on the "Budget" page
    Then the advertised toolset includes "create_table"
    And the advertised toolset includes "add_row"
    And the advertised toolset does not include "update_cell"

  # --- Outline + read_block (SPEC §7.2 progressive disclosure) -------------

  Scenario: The outline summarizes a table by its shape (rows × columns), not its cells
    Given the page contains a table block with id "t" and columns ["Category", "Planned"] and one row
    When the orchestrator prepares the page context for the agent
    Then the outline entry for "t" reads "table 1×2 (Category, Planned)"
    And the outline does not leak the cell value

  Scenario: read_block on a table returns the full table content (props + cells)
    When the agent calls read_block on "t"
    Then the response contains the table columns and rows
    And marks "t" as readable for edits this turn

  # --- Atomic batch composition (SPEC §7.2 apply semantics) ----------------

  Scenario: create_table anchors against an existing block and needs no prior read
    Given the page has a heading block "h1"
    When the agent submits an apply_edits batch with create_table anchored after "h1"
    Then the new table block is inserted after "h1"
    And a single PageRevision is recorded

  Scenario: create_table on a missing anchor rejects the whole batch
    Given the page has no block "ghost"
    When the agent submits an apply_edits batch with create_table anchored at "ghost"
    Then the batch is rejected with an instruction that the anchor does not exist
    And the page content is unchanged

  Scenario: create_table with a duplicate blockId is rejected (no silent overwrite)
    Given the page already has a block "t"
    When the agent submits an apply_edits batch with create_table using blockId "t"
    Then the batch is rejected with an instruction that "t" already exists
    And the page content is unchanged

  # --- Discover-before-edit on EXISTING tables (SPEC §7.2) ------------------

  Scenario Outline: Editing an existing table without reading it first is rejected
    Given the page has a table block "t" with at least one row
    And the agent has not read block "t" this turn
    When the agent calls "<op>" on table "t"
    Then the edit is rejected with an instruction to read the table first
    And no change is written to the page

    Examples:
      | op          |
      | add_row     |
      | add_column  |
      | update_cell |

  Scenario: add_row appends a row after the agent reads the table
    Given the page has a table block "t" with columns ["Item", "Cost"] and one row
    When the agent reads "t" and calls add_row with cells {Item: "Rent", Cost: "1000"}
    Then the table "t" now has 2 rows
    And the new row's cells contain Item "Rent" and Cost "1000"

  Scenario: add_column seeds existing rows with empty cells for the new column
    Given the page has a table block "t" with columns ["Item"] and 2 rows
    When the agent reads "t" and calls add_column with name "Actual"
    Then the table "t" now has 2 columns
    And every existing row has an empty cell for "Actual"

  Scenario: update_cell writes exactly one cell by (tableId, rowId, columnId)
    Given the page has a table block "t" with a row "r1" and column "c1" = "old"
    When the agent reads "t" and calls update_cell on ("t", "r1", "c1") with "new"
    Then the cell at ("r1", "c1") reads "new"
    And no other cells in "t" are changed

  # --- Transactional apply across mixed ops -------------------------------

  Scenario: A mixed batch of create_table + add_row applies as ONE transaction
    Given the page has a heading block "h1"
    When the agent submits an apply_edits batch containing create_table anchored after "h1" and add_row on that new table
    Then the new table is created AND has the added row in a single transaction
    And exactly one PageRevision is recorded

  Scenario: An invalid update_cell in a table batch rejects the WHOLE batch
    Given the page has a table block "t" with one row "r1"
    And the agent has read "t" this turn
    When the agent submits an apply_edits batch with a valid update_cell on "r1" and an update_cell on a missing row
    Then the entire batch is rejected
    And the page is left exactly as it was before the batch