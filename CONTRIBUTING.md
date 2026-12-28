# Contributing to SikhiToTheMax
First of all, thank you for taking the time to contribute!

The following is a set of guidelines for contributing to SikhiToTheMax and its packages, which are hosted in the [Khalis Foundation organization](https://github.com/khalisfoundation) on GitHub. These are mostly guidelines, not rules. Use your best judgment, and feel free to propose changes to this document in a pull request.

## Pull requests into experimental-release

Push your branch to this repository, not to a fork: the accuracy test needs a recording that forks cannot have. The Continuous Deployment tests take about 3 minutes, then Claude reviews the change. What they check, and what to do when one fails, is in [test/ci/README.md](test/ci/README.md).

## Styleguides
### Git Commit Messages

* Use the present tense ("Add feature" not "Added feature")
* Use the imperative mood ("Move cursor to..." not "Moves cursor to...")
* Limit the first line to 72 characters or less
* Reference issues and pull requests liberally after the first line
* When only changing documentation, include `[ci skip]` in the commit description

## JavaScript Styleguide

All JavaScript must adhere to [Airbnb JavaScript Style Guide](https://github.com/airbnb/javascript).

## CSS Styleguide

All CSS must adhere to [Stylelint Config Standard](https://github.com/stylelint/stylelint-config-standard) with properties listed in alphabetical order.

## HTML Styleguide

See [.htmlhintrc](.htmlhintrc) for the HTMLHint rules.
