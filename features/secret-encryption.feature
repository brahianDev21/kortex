# Traces to SPEC.md §11.1 (Secret encryption), §6 (Secret entity), §13 (Success criteria)

@phase1 @security
Feature: Encrypted secret storage
  As a self-hoster bringing my own API keys
  I want keys encrypted at rest under a master key I control
  So that a stolen database or backup cannot reveal my OpenRouter key

  Background:
    Given the backend is started with a valid KORTEX_MASTER_KEY

  Scenario: A stored secret round-trips through AES-256-GCM
    When I store an OpenRouter key as a Secret named "openrouter"
    Then the secret is persisted as ciphertext with an iv and an authTag
    And the plaintext key is not present anywhere in the database
    When the backend later needs the key
    Then it decrypts the secret back to the original plaintext

  Scenario: The master key is never written to the database
    When I store any secret
    Then the KORTEX_MASTER_KEY is not persisted in the database
    And the data-encryption key is derived from it at runtime via HKDF

  Scenario: The secret is never returned to the client in plaintext
    When a client requests the "openrouter" secret over the API
    Then the plaintext key is not included in the response
    And only a masked or metadata-only representation is returned

  Scenario: A wrong master key fails decryption without exposing the key
    Given a database containing a secret encrypted under one master key
    When the backend starts with a different KORTEX_MASTER_KEY
    And it attempts to decrypt the secret
    Then decryption fails with an authentication error
    And the plaintext key is never exposed

  Scenario: The server refuses to start without a master key in production
    Given no KORTEX_MASTER_KEY is set
    When the backend starts in production mode
    Then it refuses to start
    And it reports that KORTEX_MASTER_KEY is required

  Scenario: Development mode warns loudly instead of refusing
    Given no KORTEX_MASTER_KEY is set
    When the backend starts in explicit development mode
    Then it starts with an ephemeral key
    And it emits a loud warning that secrets are not durably encrypted

  Scenario: Rotating the master key re-encrypts existing secrets
    Given secrets encrypted under the current master key
    When I rotate to a new KORTEX_MASTER_KEY
    Then all secrets are re-encrypted under the new key
    And they still decrypt to their original plaintext
