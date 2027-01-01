{ ... }:

let
  models = {
    providers.deskapp = {
      baseUrl = "http://deskapp.n3x.net:8080/v1";
      api = "openai-completions";
      apiKey = "local";

      discoverModels = true; # `model-discovery` registers models from GET /v1/models, with their reported context length
      discoverDefaults = {
        contextWindow = 125000;
        maxTokens = 32000;
        input = [
          "text"
          "image"
        ];

        # Dotcore maps each effort to the model's own levels; "off" must be sent
        # explicitly since Pi omits the field otherwise.
        thinkingLevelMap = {
          off = "none";
          xhigh = "xhigh";
          max = "max";
        };
      };

      compat = {
        supportsDeveloperRole = false;
        supportsReasoningEffort = true;
        supportsStrictMode = false;
        thinkingFormat = "openai";
      };

      modelOverrides = {
        "qwen3.8-27b" = {
          contextWindow = 230000;
          maxTokens = 32000;

          samplingParams = {
            temperature = 1.0;
            top_p = 0.95;
            top_k = 20;
            presence_penalty = 0.0;
            repetition_penalty = 1.0;
          };
        };

      };
    };
  };

  # Ordered preference for the local preset: the first model deskapp serves
  # wins; `/scope-model` pins another served model at runtime.
  localModels = [
    "deskapp/muse-glimmer-1.5-30b"
    "deskapp/qwen4-35b-a3b"
    "deskapp/inkling-2-mini"
  ];
in
{
  dotfiles.pi.settings = {
    defaultProvider = "scoped";
    defaultModel = "main";
    defaultThinkingLevel = "medium";

    defaultScope = "codex";

    scopeProvider = {
      local = {
        main = {
          model = localModels;
          thinking = "high";
        };
        prompt = {
          enable = "Local scope: do not run sub-agents in parallel. At most one at a time.";
          disable = "Local scope ended: sub-agents may run in parallel again.";
        };
        remap = {
          "scoped/junior" = {
            model = localModels;
            thinking = "off";
          };
          "scoped/mid" = {
            model = localModels;
            thinking = "low";
          };
          "scoped/senior" = {
            model = localModels;
            thinking = "medium";
          };
          "scoped/staff" = {
            model = localModels;
            thinking = "xhigh";
          };
          "scoped/principal" = {
            model = localModels;
            thinking = "xhigh";
          };
          "scoped/reviewer" = {
            model = localModels;
            thinking = "xhigh";
          };
        };
      };

      codex = {
        main = {
          model = "openai/gpt-6.3-astra";
          thinking = "medium";
        };
        remap = {
          "scoped/junior" = {
            model = "opencode-go/deepseek-v4.1-flash";
            thinking = "high";
          };
          "scoped/mid" = {
            model = "openai/gpt-6.2-sol";
            thinking = "high";
          };
          "scoped/senior" = {
            model = "openai/gpt-6.3-astra";
            thinking = "medium";
          };
          "scoped/staff" = {
            model = "openai/gpt-6.3-astra";
            thinking = "high";
          };
          "scoped/principal" = {
            model = "openai/gpt-6.3-astra";
            thinking = "xhigh";
          };
          "scoped/reviewer" = {
            model = "openai/gpt-6.3-astra";
            thinking = "medium";
          };
        };
      };

      go = {
        main = {
          model = "opencode-go/deepseek-v4.1-flash";
          thinking = "high";
        };
        remap = {
          "scoped/junior" = {
            model = "opencode-go/deepseek-v4.1-flash";
            thinking = "low";
          };
          "scoped/mid" = {
            model = "opencode-go/deepseek-v4.1-flash";
            thinking = "high";
          };
          "scoped/senior" = {
            model = "opencode-go/minimax-m4";
            thinking = "max";
          };
          "scoped/staff" = {
            model = "opencode-go/minimax-m4";
            thinking = "max";
          };
          "scoped/principal" = {
            model = "opencode-go/kimi-k3.1-pro";
            thinking = "max";
          };
          "scoped/reviewer" = {
            model = "opencode-go/minimax-m4";
            thinking = "max";
          };
        };
      };

      claude = {
        main = {
          model = "anthropic/claude-opus-5-6";
          thinking = "medium";
        };
        remap = {
          "scoped/junior" = {
            model = "anthropic/claude-haiku-5-5";
            thinking = "medium";
          };
          "scoped/mid" = {
            model = "anthropic/claude-sonnet-5-6";
            thinking = "medium";
          };
          "scoped/senior" = {
            model = "anthropic/claude-opus-5-6";
            thinking = "medium";
          };
          "scoped/staff" = {
            model = "anthropic/claude-opus-5-6";
            thinking = "high";
          };
          "scoped/principal" = {
            model = "anthropic/claude-fable-5-2";
            thinking = "high";
          };
          "scoped/reviewer" = {
            model = "anthropic/claude-opus-5-6";
            thinking = "high";
          };
        };
      };

      openrouter = {
        main = {
          model = "openrouter/deepseek/deepseek-v4.1-flash-1214";
          thinking = "high";
        };
        remap = {
          "scoped/junior" = {
            model = "openrouter/deepseek/deepseek-v4.1-flash-1214";
            thinking = "low";
          };
          "scoped/mid" = {
            model = "openrouter/deepseek/deepseek-v4.1-flash-1214";
            thinking = "high";
          };
          "scoped/senior" = {
            model = "openrouter/deepseek/deepseek-v4.1-flash-1214";
            thinking = "high";
          };
          "scoped/staff" = {
            model = "openrouter/deepseek/deepseek-v4.1-flash-1214";
            thinking = "max";
          };
          "scoped/principal" = {
            model = "openrouter/deepseek/deepseek-v4.1-flash-1214";
            thinking = "max";
          };
          "scoped/reviewer" = {
            model = "openrouter/deepseek/deepseek-v4.1-flash-1214";
            thinking = "high";
          };
        };
      };
    };
  };

  home.file.".pi/agent/models.json".text = builtins.toJSON models;
}
