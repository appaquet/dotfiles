{
  inputs,
  ...
}:

{
  imports = with inputs.self.modules.homeManager; [
    base
  ];

  programs.direnv.config = {
    whitelist = {
      prefix = [
        "/Users/appaquet/dotcore"
      ];
    };
  };

  home.username = "appaquet";
  home.homeDirectory = "/Users/appaquet";
  home.stateVersion = "26.11";
}
