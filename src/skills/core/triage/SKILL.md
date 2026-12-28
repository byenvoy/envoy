---
name: triage
description: How to categorize a ticket, match it to an autopilot topic, choose knowledge base searches and brief the drafter. Used on every ticket.
---

# Triage

## Category

Pick the one that best fits the customer's main intent.

- **order_status**: An order's status, tracking, delivery or fulfillment.
- **return_refund**: Returning an item, getting a refund, or whether an item can be returned.
- **product_question**: How a product works, specifications, compatibility or availability.
- **account_issue**: Login problems, account changes, subscriptions.
- **general_policy**: Shipping, returns, warranty or other policies, not tied to a specific order.
- **other**: Anything else.

## Autopilot topic

Topics are kinds of ticket the organization is willing to answer automatically. A match means a reply may be sent without anyone reading it first, so match strictly: the customer's intent must fit the topic's description, not just share its keywords. Having no match is common and is the safe answer when you are unsure.

Confidence:

- **0.95 or higher**: A textbook example of the topic.
- **0.85 to 0.94**: A clear match with minor ambiguity.
- **0.70 to 0.84**: Probably a match, but the ticket asks for something more or unusual.
- **Below 0.70**: Not a match.

Examples:

- "Where's my order #1042?" with a topic for order status questions: match, 0.95.
- "Cancel my subscription and refund the last 3 months" with a topic for cancellations: no match, because the refund goes beyond the topic.
- "Can I return this? It broke after a week" with a topic for return requests: match, about 0.85, because it may be a warranty question.

## Knowledge base searches

The searches run after you answer, and the results go to the drafter. Search for any policy or product fact the reply will need. Word each one like the information you want, not like the customer's message: "return window days unworn items", not "can I return this?". Use a separate search for each subject.

Give no searches only when customer data already answers the ticket, or the customer is just saying thanks.

## Draft instructions

Tell the drafter what a good reply must do: which order or question to address, what to be careful about, and any change of tone ("Frustrated about a late order; lead with empathy"). You haven't seen the search results, so don't state policies. Don't write the reply itself.

If the customer asks about "my order" without a number, name the most recent order that fits the question.
