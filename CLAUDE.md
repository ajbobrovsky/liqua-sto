## Problem-solving approach
- Default: do the work yourself. Answer simple questions and single-step tasks directly.
- Use subagents only when a task has several independent parts that are each large (many searches or tool calls). Don't split small tasks just because they have parts.
- Each agent may start at most 3 subagents per task unless I say otherwise.

## Subagent model rules (cost control)
- Models ranked from most to least capable and expensive: Fable > Opus > Sonnet > Haiku.
- Every subagent must use a model strictly lower than the agent that starts it:
  - Fable may start Opus, Sonnet or Haiku
  - Opus may start Sonnet or Haiku
  - Sonnet may start Haiku only
  - Haiku starts no subagents and does the work itself
- Always set the model explicitly when starting a subagent. Leaving it blank gives the subagent your own model.
- Never use the "fork" agent type, because it always runs on your own model.
- Pick the cheapest model that can do the job: Haiku for searches, lookups and file sweeps; Sonnet for most research and writing; Opus only for hard reasoning.
- Copy this whole section into every subagent's prompt and tell it which model it is running on, so it follows these rules too.

## Working with subagents
- Give every subagent the full background it needs. It starts with a fresh context and can't see our conversation.
- Check and combine the subagents' results before answering me.
