# Traces to SPEC.md §8.5 (Notion import), §11.2 (confirmation-gated, prompt-injection safe)

@phase2
Feature: Notion import (markdown + zip)
  As a Kortex user with a Notion workspace I want to drag a markdown file or a Notion export
  zip into Kortex and get a tree of pages back, so I can move my notes over without retyping
  them or trusting the agent with destructive bulk edits.

  # --- Markdown path -------------------------------------------------------

  Scenario: Previewing a single markdown file returns a tree + outline without persisting
    Given an empty workspace
    When the operator uploads a markdown file with one heading and one bullet list
    Then the import preview lists exactly one page titled from the heading
    And the page outline includes the heading and the bullet
    And the workspace tree is still empty

  Scenario: Confirming the import creates the page with the parsed content
    Given an empty workspace
    When the operator uploads a markdown file and confirms the import
    Then a new page exists with the heading as its title
    And the new page's content has the heading and the bullet list as blocks
    And a user-authored revision is recorded for the import

  # --- Zip path ------------------------------------------------------------

  Scenario: Previewing a Notion zip surfaces every page in a tree
    Given an empty workspace
    When the operator uploads a Notion export zip with two markdown files
    Then the import preview lists both pages with their titles
    And the workspace tree is still empty

  Scenario: Confirming a zip import creates one page per markdown file
    Given an empty workspace
    When the operator uploads a Notion export zip and confirms the import
    Then two new top-level pages exist with the expected titles
    And each new page's content matches the parsed markdown blocks

  # --- Tables land in the structured-table format (Slice C) ---------------

  Scenario: A markdown table becomes a structured table block
    Given an empty workspace
    When the operator uploads a markdown file containing a pipe table
    Then the imported page contains a block of type "table"
    And the table has one row per markdown row after the header
    And the table's column ids are stable across the import

  # --- Toggles -------------------------------------------------------------

  Scenario: A Notion `<details>` toggle becomes a toggle block
    Given an empty workspace
    When the operator uploads a markdown file with a Notion-style details toggle
    Then the imported page contains a block of type "toggle"
    And the toggle's title comes from the `<summary>` text

  # --- Safety guarantees (SPEC §11.2) -------------------------------------

  Scenario: HTML tags in the uploaded markdown do not reach the outline as raw HTML
    Given an empty workspace
    When the operator uploads a markdown file containing an inline `<script>` tag
    Then the imported page's block text contains no HTML tags
    And the imported content lives in Page.content as plain blocks (not in any prompt)

  # --- Confirmation-gating (SPEC §11.2) -----------------------------------

  Scenario: Preview does not create pages, only commit does
    Given an empty workspace
    When the operator uploads a file and only calls the preview endpoint
    Then no page is created
    And a subsequent commit creates exactly one page

  # --- Failure mode --------------------------------------------------------

  Scenario: An unsupported `kind` is rejected with a 400
    When the operator posts a preview with kind "pdf"
    Then the server responds 400
