# Traces to SPEC.md §7.2 (Agent-document editing contract), §7.1 (Tool registry),
# Milestone 0, §13 (Success criteria). This is the core technical bet.

@milestone0 @agent
Feature: Agent-document editing contract
  As the agent orchestrator
  I want ID-anchored, discover-before-edit block operations applied transactionally
  So that agents reliably edit the correct blocks without corrupting the document

  Background:
    Given an onboarded workspace with a connected model
    And a page "Expenses" populated with:
      | id   | type      | summary                              |
      | b_01 | h1        | Expense categories                   |
      | b_02 | h2        | House                                |
      | b_03 | table     | Category, Planned, Actual (5 rows)   |
      | b_04 | paragraph | Rent is the largest monthly cost...  |
      | b_05 | toggle    | Notes (collapsed)                    |
      | b_06 | paragraph | Rent is the largest recurring cost...|

  # --- What the model sees: outline, not raw JSON ---

  Scenario: The agent is given a compact ID-annotated outline
    When the orchestrator prepares the page context for the agent
    Then the agent receives an outline of block id, type, and short summary
    And the agent does not receive the raw ProseMirror JSON

  # --- Discover-before-edit guardrail (enforced) ---

  Scenario Outline: Editing an unread block is rejected until discovered
    Given the agent has not read block "b_04" this turn
    When the agent calls "<op>" on block "b_04"
    Then the edit is rejected with an instruction to read the block first
    And no change is written to the page

    Examples:
      | op           |
      | update_block |
      | delete_block |
      | move_block   |

  Scenario: Reading a block permits editing it in the same turn
    When the agent reads block "b_04"
    And the agent updates block "b_04"
    Then the edit is applied
    And a PageRevision is recorded with author "agent"

  Scenario: Read permission does not carry across turns
    Given the agent read block "b_04" in a previous turn
    And a new turn has started
    When the agent calls update_block on "b_04" without reading it again
    Then the edit is rejected with an instruction to read the block first

  # --- ID-anchored targeting on a populated page (primary go/no-go metric) ---

  Scenario: Targeting the correct block among near-duplicate paragraphs
    Given blocks "b_04" and "b_06" have nearly identical summaries
    When the agent reads block "b_06" and updates it
    Then only block "b_06" is changed
    And block "b_04" is unchanged

  Scenario: Operations address blocks by id, never by position
    When the agent inserts a new block before block "b_03"
    Then the new block is placed relative to block id "b_03"
    And the operation does not rely on the numeric index of "b_03"

  # --- Transactional apply ---

  Scenario: A batch of valid operations applies as one transaction
    When the agent submits a batch that reads and edits blocks "b_02" and "b_03"
    Then all operations in the batch are applied together
    And a single PageRevision captures the batch

  Scenario: An invalid operation rejects the whole batch
    When the agent submits a batch where one operation targets a non-existent block "b_99"
    Then the entire batch is rejected
    And the page is left exactly as it was before the batch
    And no PageRevision is written for the failed batch

  # --- Concurrency: agent has edit priority ---

  Scenario: The edited section is locked read-only for the user
    When the agent begins editing the "House" section
    Then that section is locked for the user
    And the lock is visibly indicated in the editor
    And the user cannot edit that section until the agent finishes

  # --- Interrupt via chat ---

  Scenario: The user interrupts the agent mid-edit
    Given the agent is running a multi-step edit on the "House" section
    When the user sends an interrupt via chat
    Then the orchestrator halts the tool loop
    And the in-flight transaction is cleanly committed or rolled back
    And the section lock is released
