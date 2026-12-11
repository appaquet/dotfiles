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
          input = [
            "text"
            "image"
          ];

          samplingParams = {
            temperature = 1.0;
            top_p = 0.95;
            top_k = 20;
            presence_penalty = 0.0;
            repetition_penalty = 1.0;
          };
        };

        "inkling-2-mini" = {
          input = [
            "text"
            "image"
          ];
        };
      };
    };
  };

  # Ordered preference for the local preset: the first model deskapp serves
  # wins; `/scope-model` pins another served model at runtime.
  localModels = [
    "deskapp/qwen4-35b-a3b"
    "deskapp/inkling-2-mini"
  ];
in
{
  dotfiles.pi.settings = {
    defaultProvider = "scoped";
    defaultModel = "main";
    defaultThinkingLevel = "medium";

    scopeProvider = {
      local = {
        main = {
          model = localModels;
          thinking = "medium";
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
          "scoped/summary" = {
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
          model = "openai/gpt-6.2-sol";
          thinking = "high";
        };
        remap = {
          "scoped/junior" = {
            model = "opencode-go/deepseek-v4.1-flash";
            thinking = "low";
          };
          "scoped/summary" = {
            model = "openai/gpt-6-luna";
            thinking = "high";
          };
          "scoped/mid" = {
            model = "openai/gpt-6.1-terra";
            thinking = "medium";
          };
          "scoped/senior" = {
            model = "openai/gpt-6.2-sol";
            thinking = "high";
          };
          "scoped/staff" = {
            model = "openai/gpt-6.2-sol";
            thinking = "xhigh";
          };
          "scoped/principal" = {
            model = "openai/gpt-6.2-astra";
            thinking = "medium";
          };
          "scoped/reviewer" = {
            model = "openai/gpt-6.2-sol";
            thinking = "medium";
          };
        };
      };

      # See docs/features/2026/08/28-pi-opencode-scope for calculation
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
          "scoped/summary" = {
            model = "opencode-go/deepseek-v4.1-flash";
            thinking = "low";
          };
          "scoped/mid" = {
            model = "opencode-go/deepseek-v4.1-flash";
            thinking = "high";
          };
          "scoped/senior" = {
            model = "opencode-go/glm-5.3-flash";
            thinking = "medium";
          };
          "scoped/staff" = {
            model = "opencode-go/glm-5.3-flash";
            thinking = "max";
          };
          "scoped/principal" = {
            model = "opencode-go/glm-5.3";
            thinking = "max";
          };
          "scoped/reviewer" = {
            model = "opencode-go/qwen3.8-flash";
            thinking = "high";
          };
        };
      };

      claude-credits = {
        main = {
          model = "anthropic-credits/claude-opus-5-5";
          thinking = "medium";
        };
        remap = {
          "scoped/junior" = {
            model = "anthropic-credits/claude-haiku-5-5";
            thinking = "medium";
          };
          "scoped/summary" = {
            model = "anthropic-credits/claude-haiku-5-5";
            thinking = "medium";
          };
          "scoped/mid" = {
            model = "anthropic-credits/claude-sonnet-5-5";
            thinking = "medium";
          };
          "scoped/senior" = {
            model = "anthropic-credits/claude-opus-5-5";
            thinking = "medium";
          };
          "scoped/staff" = {
            model = "anthropic-credits/claude-opus-5-5";
            thinking = "high";
          };
          "scoped/principal" = {
            model = "anthropic-credits/claude-fable-5-1";
            thinking = "high";
          };
          "scoped/reviewer" = {
            model = "anthropic-credits/claude-opus-5-5";
            thinking = "high";
          };
        };
      };
    };
  };

  home.file.".pi/agent/models.json".text = builtins.toJSON models;
}
